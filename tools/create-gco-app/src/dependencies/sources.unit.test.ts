import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getDependencySources } from './sources.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');

describe('dependency sources', () => {
  it('loads pnpm catalog versions', async () => {
    const sources = await getDependencySources();

    expect(sources.catalogVersion('typescript')).toBe('^6.0.3');
    expect(sources.catalogVersion('@eslint/js')).toBe('^10.0.1');
  });

  it('loads npm package source versions', async () => {
    const sources = await getDependencySources();

    expect(
      sources.npmVersion('frontend', 'devDependencies', 'astro'),
    ).toBe('^6.2.1');
    expect(
      sources.npmVersion('d1', 'peerDependencies', 'drizzle-orm'),
    ).toBe('^0.45.0');
    expect(
      sources.npmVersion('e2e', 'devDependencies', '@playwright/test'),
    ).toBe('^1.59.1');
  });

  it('loads backend go version and require entries', async () => {
    const sources = await getDependencySources();

    expect(sources.go.version).toBe('1.26.2');
    expect(sources.go.requires).toContainEqual({
      module: 'github.com/jackc/pgx/v5',
      version: 'v5.9.2',
    });
  });

  it('fails fast for missing version lookups', async () => {
    const sources = await getDependencySources();

    expect(() => sources.catalogVersion('missing-package')).toThrow(
      'Missing catalog dependency source',
    );
    expect(() =>
      sources.npmVersion('root', 'devDependencies', 'missing-package'),
    ).toThrow('Missing npm dependency source');
  });

  it('keeps generated dependency templates source-backed', async () => {
    const templatePaths = [
      'root/package.json.eta',
      'root/pnpm-workspace.yaml.eta',
      'components/frontend/package.json.eta',
      'components/worker/package.json.eta',
      'components/d1/package.json.eta',
      'components/backend/go.mod.eta',
      'e2e/package.json.eta',
    ];

    const offenders: string[] = [];

    for (const templatePath of templatePaths) {
      const content = await readFile(path.join(TEMPLATES_DIR, templatePath), 'utf-8');
      const lines = content.split('\n');

      let inOverrides = false;
      let braceDepth = 0;

      lines.forEach((line, index) => {
        if (/"overrides"\s*:\s*\{/.test(line)) {
          inOverrides = true;
          braceDepth = 1;
          return;
        }
        if (inOverrides) {
          braceDepth += (line.match(/\{/g) ?? []).length;
          braceDepth -= (line.match(/\}/g) ?? []).length;
          if (braceDepth <= 0) inOverrides = false;
          return;
        }

        const jsonVersionLiteral = /^\s+"([^"]+)":\s+"(?:\^|~|>=|[0-9]+\.)/.exec(line);
        const yamlVersionLiteral = /^\s+[^<\s][^:]+:\s+(?:\^|~|>=|[0-9]+\.)/.exec(line);
        const goVersionLiteral = /^\s*(?:go\s+[0-9]+\.|[\w./-]+\s+v[0-9]+\.)/.exec(line);

        if (jsonVersionLiteral?.[1] === 'version') return;

        if (jsonVersionLiteral || yamlVersionLiteral || goVersionLiteral) {
          offenders.push(`${templatePath}:${index + 1}: ${line.trim()}`);
        }
      });
    }

    expect(offenders).toEqual([]);
  });
});
