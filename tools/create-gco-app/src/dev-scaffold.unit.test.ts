import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import {
  parseComponents,
  parseDevScaffoldArgs,
  regenerateDevScaffold,
  resolveDevOutDir,
} from '../scripts/dev-scaffold.js';

const generatedDirs: string[] = [];

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  await Promise.all(
    generatedDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('dev scaffold argument parsing', () => {
  it('defaults to a full-stack scaffold', () => {
    const config = parseDevScaffoldArgs([]);

    expect(config.projectName).toBe('dev-app');
    expect(config.includeE2e).toBe(true);
    expect(config.watch).toBe(false);
    expect(config.components).toEqual({
      frontend: ['main'],
      worker: ['api'],
      backend: ['api'],
      d1: ['main'],
    });
  });

  it('parses explicit components as the whole component set', () => {
    const config = parseDevScaffoldArgs(['--', '--components', 'worker:api,worker:admin']);

    expect(config.components).toEqual({
      frontend: [],
      worker: ['api', 'admin'],
      backend: [],
      d1: [],
    });
  });

  it('supports root-only scaffold without e2e', () => {
    const config = parseDevScaffoldArgs(['--components', 'none', '--no-e2e']);

    expect(config.components).toEqual({
      frontend: [],
      worker: [],
      backend: [],
      d1: [],
    });
    expect(config.includeE2e).toBe(false);
  });

  it('rejects invalid component specs', () => {
    expect(() => parseComponents('api')).toThrow(/Invalid component spec/);
    expect(() => parseComponents('unknown:api')).toThrow(/Invalid component type/);
  });

  it('rejects output paths outside .dev-scaffold', () => {
    expect(() => resolveDevOutDir('dev-app', '../outside')).toThrow(
      /inside \.dev-scaffold/,
    );
  });
});

describe('dev scaffold regeneration', () => {
  it('regenerates a worker-only scaffold into .dev-scaffold', async () => {
    const projectName = `dev-test-${Date.now()}`;
    const outDir = resolveDevOutDir(projectName);
    generatedDirs.push(outDir);

    await regenerateDevScaffold({
      projectName,
      outDir,
      components: {
        frontend: [],
        worker: ['api'],
        backend: [],
        d1: [],
      },
      includeE2e: false,
      watch: false,
    });

    expect(
      await exists(path.join(outDir, 'cloudflare', 'workers', 'api', 'package.json')),
    ).toBe(true);
    expect(await exists(path.join(outDir, 'frontend'))).toBe(false);
    expect(await exists(path.join(outDir, 'backend'))).toBe(false);
    expect(await exists(path.join(outDir, 'e2e'))).toBe(false);
  });
});
