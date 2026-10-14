/**
 * A scaffold declares what `gco-i18n translate` reaches its models through: `@galanov-and-co/agent` and the harness
 * package of each provider it runs on, `@galanov-and-co/agent-claude` and `@galanov-and-co/agent-codex`.
 *
 * `@galanov-and-co/i18n-cli` holds the three as optional peers, so a project that translates installs them itself.
 * The scaffold does that for its owner in four places, each read here from real scaffolds (`createProject`, no
 * install) of every shape in `SHAPES`: the catalog entries, the root devDependencies, the build rulings and the
 * README paragraph on the logins. A fifth, the packages' licence rows, belongs to the first-party ledger, which
 * `license-gate.integration.test.ts` holds to the catalog. Each catalog range is read against the workspace
 * package's version, and the paragraph against the workspace tool it describes.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import semver from 'semver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createProject } from './create.js';

const AGENT = '@galanov-and-co/agent';
/** The agent and the two harness packages, each with its directory in this repository. */
const MODEL_LAYER: Record<string, string> = {
  [AGENT]: 'packages/agent',
  '@galanov-and-co/agent-claude': 'packages/agent-claude',
  '@galanov-and-co/agent-codex': 'packages/agent-codex',
};
const TOOL = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(TOOL, '..', '..');

interface Workspace {
  allowBuilds: Record<string, boolean>;
  catalog: Record<string, string>;
}

/**
 * A project of nothing, of each component type alone and of all of them: a root devDependency or a README paragraph
 * that the presence or the absence of one component type removes is missing from one of these.
 */
const SHAPES: Record<string, Parameters<typeof createProject>[0]['components']> = {
  'no component': {},
  'a frontend': { frontend: ['main'] },
  'a worker': { worker: ['api'] },
  'a go service': { go: ['server'] },
  'a mobile app': { mobile: ['app'] },
  'one of every type': { frontend: ['main'], worker: ['api'], go: ['server'], mobile: ['app'] },
};

const targetDirs = new Map<string, string>();
let root = '';
const workspaceVersions = new Map<string, string>();
let source: Workspace = { allowBuilds: {}, catalog: {} };

function rendered(shape: string, file: string): Promise<string> {
  const targetDir = targetDirs.get(shape);
  if (targetDir === undefined) throw new Error(`no scaffold of ${shape}`);
  return readFile(path.join(targetDir, file), 'utf-8');
}

/** The paragraph of the scaffold README's "## Languages" that names the agent, on one line. */
async function agentParagraph(shape: string): Promise<string> {
  const section = /\n## Languages\n([\s\S]*?)\n## /.exec(await rendered(shape, 'README.md'))?.[1];
  expect(section, 'the "## Languages" section of the scaffold README').toBeTruthy();
  const paragraph = section!.split('\n\n').find((block) => block.includes(AGENT));
  expect(paragraph, `a paragraph of "## Languages" naming ${AGENT}`).toBeTruthy();
  return paragraph!.replace(/\s+/g, ' ');
}

beforeAll(async () => {
  for (const [name, dir] of Object.entries(MODEL_LAYER)) {
    const manifest = JSON.parse(await readFile(path.join(REPO, dir, 'package.json'), 'utf-8')) as {
      name: string;
      version: string;
    };
    expect(manifest.name).toBe(name);
    workspaceVersions.set(name, manifest.version);
  }
  source = parseYaml(await readFile(path.join(TOOL, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf-8')) as Workspace;
  root = await mkdtemp(path.join(tmpdir(), 'cga-agent-'));
  for (const [index, [shape, components]] of Object.entries(SHAPES).entries()) {
    const targetDir = path.join(root, `shape-${index}`);
    await createProject({
      projectName: 'agent-probe',
      org: 'test-org',
      domain: 'agent-probe.dev',
      targetDir,
      components,
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    targetDirs.set(shape, targetDir);
  }
}, 120_000);

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("the scaffold catalog and gco-i18n translate's model layer", () => {
  it.each(Object.keys(MODEL_LAYER))("holds %s on a range the workspace package's version is inside", (name) => {
    const range = source.catalog[name];
    const version = workspaceVersions.get(name);
    expect(version, `the workspace version of ${name}`).toBeTruthy();
    expect(semver.validRange(range), `the catalog's range ${JSON.stringify(range)} as semver reads it`).not.toBeNull();
    const inside = range !== undefined && semver.satisfies(version!, range);
    expect(inside, `the workspace ${name} ${version} against the catalog's ${range}`).toBe(true);
  });
});

describe.each(Object.keys(SHAPES))("a scaffold of %s and gco-i18n translate's model layer", (shape) => {
  it("carries the catalog's range for the agent and for each harness package", async () => {
    const workspace = parseYaml(await rendered(shape, 'pnpm-workspace.yaml')) as Workspace;
    for (const name of Object.keys(MODEL_LAYER)) {
      expect(source.catalog[name], `the catalog's range for ${name}`).toBeTruthy();
      expect(workspace.catalog[name], name).toBe(source.catalog[name]);
    }
  });

  it('declares the agent and each harness package as a root devDependency from the catalog, beside the tool', async () => {
    const { devDependencies } = JSON.parse(await rendered(shape, 'package.json')) as {
      devDependencies: Record<string, string>;
    };
    expect(devDependencies['@galanov-and-co/i18n-cli']).toBe('catalog:');
    for (const name of Object.keys(MODEL_LAYER)) expect(devDependencies[name], name).toBe('catalog:');
  });

  // `@google/genai` arrives under Pi alone (`@galanov-and-co/agent-pi`), which `gco-i18n translate` does not use and
  // the scaffold does not declare: a ruling on it would name a package no scaffold installs.
  it('rules on no build script of a harness the scaffold does not declare, and keeps its esbuild and protobufjs rulings', async () => {
    const { allowBuilds } = parseYaml(await rendered(shape, 'pnpm-workspace.yaml')) as Workspace;
    expect(Object.keys(allowBuilds)).not.toContain('@google/genai');
    expect(allowBuilds['esbuild']).toBe(true);
    expect(allowBuilds['protobufjs']).toBe(true);
  });

  it('says in its README what translate needs: the agent, its harness packages, the logins, no API key, and where the rest is', async () => {
    const text = await agentParagraph(shape);
    expect(text).toContain('`translate`');
    for (const name of Object.keys(MODEL_LAYER)) expect(text).toContain(`\`${name}\``);
    expect(text).toContain('each a root devDependency');
    expect(text).toContain('`claude` or `codex` logged in on a subscription (`claude auth status`, `codex login status`)');
    expect(text).toContain('and both for review on the other provider');
    expect(text).toContain('no API key');
    expect(text).toContain('a key or token in the environment is not used');
    expect(text).toContain('"The model layer" in `node_modules/@galanov-and-co/i18n-cli/README.md`');
  });
});

describe("the scaffold README and the workspace's gco-i18n", () => {
  // The paragraph describes the tool as much as the scaffold: it sends its reader to a heading of the tool's README,
  // and a project has to install the agent and the harness packages itself only while the tool holds them as peers.
  // Both are read from the workspace tool, so this is red in any tree whose `tools/i18n-cli` has no such heading or
  // does not hold the three as peers, whatever the scaffold renders: the paragraph must not ship beside a tool it is
  // false of.
  it('names a heading the workspace tool has, and packages the workspace tool holds as peers', async () => {
    const text = await agentParagraph('no component');
    const heading = /"([^"]+)" in `node_modules\/@galanov-and-co\/i18n-cli\/README\.md`/.exec(text)?.[1];
    expect(heading, 'the heading the paragraph names').toBeTruthy();
    const toolReadme = await readFile(path.join(REPO, 'tools/i18n-cli/README.md'), 'utf-8');
    const headings = toolReadme.split('\n').flatMap((line) => /^#{1,6} (.+)$/.exec(line)?.[1] ?? []);
    expect(headings.length).toBeGreaterThan(0);
    const tool = JSON.parse(await readFile(path.join(REPO, 'tools/i18n-cli/package.json'), 'utf-8')) as {
      name: string;
      peerDependencies?: Record<string, string>;
    };
    expect(tool.name).toBe('@galanov-and-co/i18n-cli');
    expect({
      [`the tool's README has the heading "${heading}"`]: headings.includes(heading!),
      'the peers the tool holds': Object.keys(tool.peerDependencies ?? {}).sort(),
    }).toEqual({
      [`the tool's README has the heading "${heading}"`]: true,
      'the peers the tool holds': Object.keys(MODEL_LAYER).sort(),
    });
  });
});
