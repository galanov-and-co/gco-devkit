/**
 * A scaffold declares what `gco-i18n translate` reaches its models through, `@galanov-and-co/agent`.
 *
 * `@galanov-and-co/i18n-cli` holds the agent as an optional peer, so a project that translates installs it itself.
 * The scaffold does that for its owner in five places, each read here from a real scaffold (`createProject`, no
 * install): the catalog entry, the root devDependency, the one build ruling the agent's tree needs, the licence row
 * and the README paragraph on the logins. The catalog range is read against the workspace agent's version, not typed.
 */

import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createProject } from './create.js';

const AGENT = '@galanov-and-co/agent';
const TOOL = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(TOOL, '..', '..');

interface Workspace {
  allowBuilds: Record<string, boolean>;
  catalog: Record<string, string>;
}

// createProject seeds the wiki when a checkout is reachable, and GCO_WIKI_PATH would point at the real corpus.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
let targetDir = '';

const rendered = (file: string): Promise<string> => readFile(path.join(targetDir, file), 'utf-8');

beforeAll(async () => {
  delete process.env['GCO_WIKI_PATH'];
  targetDir = path.join(tmpdir(), `cga-agent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await createProject({
    projectName: 'agent-probe',
    org: 'test-org',
    domain: 'agent-probe.dev',
    targetDir,
    components: { worker: ['api'] },
    databases: {},
    install: false,
    git: false,
    seedWiki: false,
  });
}, 120_000);

afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  if (targetDir) await rm(targetDir, { recursive: true, force: true });
});

describe("a scaffold and gco-i18n translate's model layer", () => {
  it("holds the agent in its catalog on a caret range of the workspace agent's version", async () => {
    const { version } = JSON.parse(await readFile(path.join(REPO, 'packages/agent/package.json'), 'utf-8')) as {
      version: string;
    };
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const source = parseYaml(
      await readFile(path.join(TOOL, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf-8'),
    ) as Workspace;
    expect(source.catalog[AGENT]).toBe(`^${version}`);
    const workspace = parseYaml(await rendered('pnpm-workspace.yaml')) as Workspace;
    expect(workspace.catalog[AGENT]).toBe(`^${version}`);
  });

  it('declares the agent as a root devDependency from the catalog, beside the tool', async () => {
    const { devDependencies } = JSON.parse(await rendered('package.json')) as {
      devDependencies: Record<string, string>;
    };
    expect(devDependencies['@galanov-and-co/i18n-cli']).toBe('catalog:');
    expect(devDependencies[AGENT]).toBe('catalog:');
  });

  it("refuses the one build script the agent's tree adds, and keeps its esbuild and protobufjs rulings", async () => {
    const { allowBuilds } = parseYaml(await rendered('pnpm-workspace.yaml')) as Workspace;
    expect(allowBuilds['@google/genai']).toBe(false);
    expect(allowBuilds['esbuild']).toBe(true);
    expect(allowBuilds['protobufjs']).toBe(true);
  });

  it("carries the agent's first-party licence row, once", async () => {
    const { PackageOverrides } = parseToml(await rendered('osv-scanner.toml')) as {
      PackageOverrides: { name: string; license?: { ignore?: boolean } }[];
    };
    expect(PackageOverrides.map((row) => row.name)).toContain('@galanov-and-co/i18n-cli');
    const rows = PackageOverrides.filter((row) => row.name === AGENT);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.license).toEqual({ ignore: true });
  });

  it('says in its README what translate needs: the agent, a subscription login, no API key, and where the rest is', async () => {
    const readme = await rendered('README.md');
    const section = /\n## Languages\n([\s\S]*?)\n## /.exec(readme)?.[1];
    expect(section, 'the "## Languages" section of the scaffold README').toBeTruthy();
    const paragraph = section!.split('\n\n').find((block) => block.includes(AGENT));
    expect(paragraph, `a paragraph of "## Languages" naming ${AGENT}`).toBeTruthy();
    const text = paragraph!.replace(/\s+/g, ' ');
    expect(text).toContain('`translate`');
    expect(text).toContain('root devDependency');
    expect(text).toContain('`claude` or `codex` logged in on a subscription (`claude auth status`, `codex login status`)');
    expect(text).toContain('no API key');
    expect(text).toContain('"The model layer" in `node_modules/@galanov-and-co/i18n-cli/README.md`');
  });
});
