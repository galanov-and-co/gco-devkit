/**
 * A scaffold declares what `gco-i18n translate` reaches its models through, `@galanov-and-co/agent`.
 *
 * `@galanov-and-co/i18n-cli` holds the agent as an optional peer, so a project that translates installs it itself.
 * The scaffold does that for its owner in four places, each read here from real scaffolds (`createProject`, no
 * install) of every shape in `SHAPES`: the catalog entry, the root devDependency, the one build ruling the agent's
 * tree needs and the README paragraph on the logins. A fifth, the agent's licence row, belongs to the first-party
 * ledger, which `license-gate.integration.test.ts` holds to the catalog. The catalog range is read against the
 * workspace agent's version and the paragraph against the workspace tool it describes; neither is typed here.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

/**
 * None of the four places depends on what a project is made of, so each is read from a project of nothing, of each
 * component type alone and of all of them: a condition on a component type leaves the place out of one of these.
 */
const SHAPES: Record<string, Parameters<typeof createProject>[0]['components']> = {
  'no component': {},
  'a frontend': { frontend: ['main'] },
  'a worker': { worker: ['api'] },
  'a go service': { go: ['server'] },
  'a mobile app': { mobile: ['app'] },
  'one of every type': { frontend: ['main'], worker: ['api'], go: ['server'], mobile: ['app'] },
};

/** `x.y.z` as three numbers. @throws on any other form: a pre-release or a build tag is not compared here. */
function triple(version: unknown): [number, number, number] {
  const match = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)$/.exec(version) : null;
  if (!match) throw new Error(`not an x.y.z version: ${JSON.stringify(version)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Whether `version` is inside the caret range `range`, as pnpm reads one: from the floor up to the next change of
 * the floor's leftmost non-zero part.
 *
 * @throws on a range that is not `^x.y.z`, and on a version that is not `x.y.z`: a range this cannot read is a
 *   failure, never a pass.
 */
function satisfiesCaret(version: unknown, range: unknown): boolean {
  if (typeof range !== 'string' || !range.startsWith('^')) {
    throw new Error(`not a caret range: ${JSON.stringify(range)}`);
  }
  const [major, minor, patch] = triple(version);
  const [floorMajor, floorMinor, floorPatch] = triple(range.slice(1));
  if (floorMajor > 0) {
    return major === floorMajor && (minor > floorMinor || (minor === floorMinor && patch >= floorPatch));
  }
  if (floorMinor > 0) return major === 0 && minor === floorMinor && patch >= floorPatch;
  return major === 0 && minor === 0 && patch === floorPatch;
}

// createProject seeds the wiki when a checkout is reachable, and GCO_WIKI_PATH would point at the real corpus.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
const targetDirs = new Map<string, string>();
let root = '';
let agentVersion = '';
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
  delete process.env['GCO_WIKI_PATH'];
  ({ version: agentVersion } = JSON.parse(
    await readFile(path.join(REPO, 'packages/agent/package.json'), 'utf-8'),
  ) as { version: string });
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
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  if (root) await rm(root, { recursive: true, force: true });
});

describe('the caret range the catalog is read by', () => {
  it.each([
    ['0.3.0', '^0.3.0', true],
    ['0.3.1', '^0.3.0', true],
    ['0.3.0', '^0.3.1', false],
    ['0.2.9', '^0.3.0', false],
    ['0.4.0', '^0.3.0', false],
    ['1.0.0', '^0.3.0', false],
    ['1.3.0', '^0.3.0', false],
    ['1.2.3', '^1.2.3', true],
    ['1.2.4', '^1.2.3', true],
    ['1.3.0', '^1.2.3', true],
    ['1.2.2', '^1.2.3', false],
    ['1.1.9', '^1.2.3', false],
    ['2.0.0', '^1.2.3', false],
    ['2.2.3', '^1.2.3', false],
    ['2.3.0', '^1.2.3', false],
    ['0.9.9', '^1.0.0', false],
    ['0.0.3', '^0.0.3', true],
    ['0.0.4', '^0.0.3', false],
    ['0.1.0', '^0.0.3', false],
    ['0.1.3', '^0.0.3', false],
    ['1.0.3', '^0.0.3', false],
  ])('%s against %s: %s', (version, range, inside) => {
    expect(satisfiesCaret(version, range)).toBe(inside);
  });

  const NOT_CARET = ['0.3.0', '~0.3.0', '>=0.3.0', '^0.3', '^0.3.0-beta.1', '^0.3.0 || ^0.4.0', 'workspace:^', '*', ''];

  it.each([...NOT_CARET, undefined])('refuses the range %j', (range) => {
    expect(() => satisfiesCaret('0.3.0', range)).toThrow(/not a caret range|not an x\.y\.z version/);
  });

  it.each(['0.3', '0.3.1-beta.1', 'v0.3.1', undefined])('refuses the version %j', (version) => {
    expect(() => satisfiesCaret(version, '^0.3.0')).toThrow(/not an x\.y\.z version/);
  });
});

describe("the scaffold catalog and gco-i18n translate's model layer", () => {
  it("holds the agent on a caret range the workspace agent's version is inside", () => {
    const range = source.catalog[AGENT];
    const inside = satisfiesCaret(agentVersion, range);
    expect(inside, `the workspace agent ${agentVersion} against the catalog's ${range}`).toBe(true);
  });
});

describe.each(Object.keys(SHAPES))("a scaffold of %s and gco-i18n translate's model layer", (shape) => {
  it("carries the catalog's range for the agent, with the workspace agent's version inside it", async () => {
    const workspace = parseYaml(await rendered(shape, 'pnpm-workspace.yaml')) as Workspace;
    expect(satisfiesCaret(agentVersion, workspace.catalog[AGENT])).toBe(true);
    expect(workspace.catalog[AGENT]).toBe(source.catalog[AGENT]);
  });

  it('declares the agent as a root devDependency from the catalog, beside the tool', async () => {
    const { devDependencies } = JSON.parse(await rendered(shape, 'package.json')) as {
      devDependencies: Record<string, string>;
    };
    expect(devDependencies['@galanov-and-co/i18n-cli']).toBe('catalog:');
    expect(devDependencies[AGENT]).toBe('catalog:');
  });

  it("refuses the one build script the agent's tree adds, and keeps its esbuild and protobufjs rulings", async () => {
    const { allowBuilds } = parseYaml(await rendered(shape, 'pnpm-workspace.yaml')) as Workspace;
    expect(allowBuilds['@google/genai']).toBe(false);
    expect(allowBuilds['esbuild']).toBe(true);
    expect(allowBuilds['protobufjs']).toBe(true);
  });

  it('says in its README what translate needs: the agent, the logins, no API key, and where the rest is', async () => {
    const text = await agentParagraph(shape);
    expect(text).toContain('`translate`');
    expect(text).toContain('root devDependency');
    expect(text).toContain('`claude` or `codex` logged in on a subscription (`claude auth status`, `codex login status`)');
    expect(text).toContain('and both for review on the other provider');
    expect(text).toContain('no API key');
    expect(text).toContain('a key or token in the environment is not used');
    expect(text).toContain('"The model layer" in `node_modules/@galanov-and-co/i18n-cli/README.md`');
  });
});

describe("the scaffold README and the workspace's gco-i18n", () => {
  // The paragraph describes the tool as much as the scaffold: it sends its reader to a heading of the tool's README,
  // and a project has to install the agent itself only while the tool holds it as a peer. Both are read from the
  // workspace tool, so this is red in any tree whose `tools/i18n-cli` has no such heading or does not hold the
  // agent as a peer, whatever the scaffold renders: the paragraph must not ship beside a tool it is false of.
  it('names a heading the workspace tool has, and a package the workspace tool holds as a peer', async () => {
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
      'the tool holds the agent as a peer': Object.keys(tool.peerDependencies ?? {}).includes(AGENT),
    }).toEqual({
      [`the tool's README has the heading "${heading}"`]: true,
      'the tool holds the agent as a peer': true,
    });
  });
});
