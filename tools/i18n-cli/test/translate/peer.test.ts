/**
 * The guards on the tool's optional peers, `@galanov-and-co/agent` and the harness packages `translate` runs on,
 * `@galanov-and-co/agent-claude` and `@galanov-and-co/agent-codex`: what the manifest declares, that each workspace
 * package is inside its declared range, that the tool names the packages in its loader alone, in its source and as
 * built, and that no call can be billed to an API key. They read the manifest, `src`, the built `dist` and the
 * installed package; none starts a run.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { HARNESS_PACKAGE, loadAgent, loadHarness, peerRange } from '../../src/translate/agent.js';

const TOOL = path.resolve(import.meta.dirname, '..', '..');
const AGENT = '@galanov-and-co/agent';
/** The harness packages, one per harness `translate` runs on. */
const HARNESSES = ['@galanov-and-co/agent-claude', '@galanov-and-co/agent-codex'];
const PEERS = [AGENT, ...HARNESSES];
const json = <T>(file: string): T => JSON.parse(readFileSync(path.join(TOOL, file), 'utf8')) as T;
/** Every file under `dir` of the tool, as a path from the tool's root. */
const filesUnder = (dir: string): string[] =>
  readdirSync(path.join(TOOL, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(TOOL, path.join(e.parentPath, e.name)))
    .sort();
const naming = (files: readonly string[], text: string): string[] => files.filter((f) => readFileSync(path.join(TOOL, f), 'utf8').includes(text));

/** Whether `version` is inside `range`: caret ranges joined by `||`, the one form the manifest holds. */
function inside(version: string, range: string): boolean {
  const numbers = (text: string, pattern: RegExp): [number, number, number] => {
    const found = pattern.exec(text);
    if (found === null) throw new Error(`${text} is not read here: the check reads x.y.z versions and caret ranges`);
    return [Number(found[1]), Number(found[2]), Number(found[3])];
  };
  const [major, minor, patch] = numbers(version, /^(\d+)\.(\d+)\.(\d+)$/);
  return range.split('||').some((part) => {
    const [floorMajor, floorMinor, floorPatch] = numbers(part.trim(), /^\^(\d+)\.(\d+)\.(\d+)$/);
    if (floorMajor > 0) return major === floorMajor && (minor > floorMinor || (minor === floorMinor && patch >= floorPatch));
    if (floorMinor > 0) return major === 0 && minor === floorMinor && patch >= floorPatch;
    return major === 0 && minor === 0 && patch === floorPatch;
  });
}

/**
 * The packages a product's install brings in with the tool, by manifest field: `dependencies` and
 * `optionalDependencies` by key, and the bundled list by name under either spelling (`true` there bundles the
 * `dependencies`, which are read already). A field the manifest does not hold is read as empty.
 */
function installedWith(manifest: Readonly<Record<string, unknown>>): string[] {
  const keys = (field: string): string[] => Object.keys((manifest[field] ?? {}) as object);
  const list = (field: string): string[] => (Array.isArray(manifest[field]) ? (manifest[field] as string[]) : []);
  return [...keys('dependencies'), ...keys('optionalDependencies'), ...list('bundleDependencies'), ...list('bundledDependencies')];
}
/** A model layer by name: the agent, a harness package of it, the retired `llm`, and a model vendor's SDK by its scope or name. */
const layer = (name: string): boolean => /^@galanov-and-co\/(agent(-claude|-codex|-pi)?|llm)$/.test(name) || /^@(anthropic-ai|openai|earendil-works|google)\//.test(name) || name === 'openai';

describe('the manifest', () => {
  const manifest = json<Record<'dependencies' | 'devDependencies' | 'peerDependencies', Record<string, string>> & { peerDependenciesMeta: unknown }>('package.json');

  it('names no model layer among what a product installs with the tool: its dependencies, optional and bundled ones', () => {
    expect(Object.keys(manifest.dependencies).length).toBeGreaterThan(0);
    expect(installedWith(manifest)).toEqual(expect.arrayContaining(Object.keys(manifest.dependencies)));
    expect(installedWith(manifest).filter(layer)).toEqual([]);
  });

  it('reads every field a product installs from, an absent one as empty, and a model layer in each', () => {
    expect(installedWith({})).toEqual([]);
    expect(installedWith({ dependencies: { a: '1' }, optionalDependencies: { b: '1' }, bundleDependencies: ['c'], bundledDependencies: ['d'], devDependencies: { e: '1' }, peerDependencies: { f: '1' } })).toEqual(['a', 'b', 'c', 'd']);
    expect(installedWith({ dependencies: { a: '1' }, bundleDependencies: true })).toEqual(['a']);
    for (const name of [...PEERS, '@galanov-and-co/agent-pi', '@galanov-and-co/llm', '@anthropic-ai/claude-agent-sdk', '@openai/codex', '@earendil-works/pi-ai', '@google/genai', 'openai']) {
      for (const held of [{ dependencies: { [name]: '1' } }, { optionalDependencies: { [name]: '1' } }, { bundleDependencies: [name] }, { bundledDependencies: [name] }]) {
        expect(installedWith(held).filter(layer), JSON.stringify(held)).toEqual([name]);
      }
    }
    expect(['@galanov-and-co/i18n', '@galanov-and-co/agent-extras', '@formatjs/intl-pluralrules', 'openai-fetch'].filter(layer)).toEqual([]);
  });

  it('declares the agent and the two harness packages as its optional peers, each on a workspace caret range, and installs each for the tests', () => {
    expect(Object.keys(manifest.peerDependencies)).toEqual(PEERS);
    expect(Object.values(HARNESS_PACKAGE)).toEqual(HARNESSES);
    for (const name of PEERS) {
      expect(manifest.peerDependencies[name], name).toMatch(/^workspace:\^\d+\.\d+\.\d+( \|\| \^\d+\.\d+\.\d+)*$/);
      expect(manifest.devDependencies[name], name).toBe('workspace:^');
    }
    expect(manifest.peerDependencies[AGENT]).toBe('workspace:^1.0.0');
    for (const name of HARNESSES) expect(manifest.peerDependencies[name], name).toBe('workspace:^1.0.0');
    expect(manifest.peerDependenciesMeta).toEqual(Object.fromEntries(PEERS.map((name) => [name, { optional: true }])));
  });

  it.each(PEERS)("holds a peer range the workspace %s's version is inside", (name) => {
    const { version } = json<{ version: string }>(`node_modules/${name}/package.json`);
    const range = peerRange(undefined, name);
    expect(inside(version, range), `${name} ${version} is outside i18n-cli's peer range ${range}: widen the range and release i18n-cli first, then merge that package's release`).toBe(true);
  });

  it('reads a range as pnpm does: inside from the floor up to the next breaking version, and each side of a widened range', () => {
    expect(['0.3.0', '0.3.9', '0.2.9', '0.4.0', '1.3.0'].map((v) => inside(v, '^0.3.0'))).toEqual([true, true, false, false, false]);
    expect(['0.3.1', '0.4.0', '0.5.0'].map((v) => inside(v, '^0.3.0 || ^0.4.0'))).toEqual([true, true, false]);
    expect(['1.2.3', '1.9.0', '1.2.2', '2.0.0'].map((v) => inside(v, '^1.2.3'))).toEqual([true, true, false, false]);
    expect(() => inside('0.3.0', '>=0.3.0')).toThrow('>=0.3.0 is not read here');
  });
});

describe("the tool's source", () => {
  it('holds the agent and its harness packages as module specifiers in its loader alone: no other file imports one, by type or when run', () => {
    // A package or a subpath of it as a quoted string, or in a template literal given to import() or require().
    // A comment names the package in backticks, which neither form reads.
    const specifier = /['"]@galanov-and-co\/agent(?:-claude|-codex|-pi)?(?:\/[^'"]*)?['"]|\b(?:import|require)\s*\(\s*`@galanov-and-co\/agent(?:-claude|-codex|-pi)?(?:\/[^`]*)?`/;
    const holding = filesUnder('src').filter((f) => specifier.test(readFileSync(path.join(TOOL, f), 'utf8')));
    expect(holding).toEqual(['src/translate/agent.ts']);
    const loader = readFileSync(path.join(TOOL, 'src/translate/agent.ts'), 'utf8');
    for (const name of PEERS) expect(loader, name).toContain(`import('${name}')`);
    expect(loader).not.toContain('@galanov-and-co/agent-pi');
  });
});

describe('the built tool', () => {
  it('names the agent in its loader alone, and in no declaration file', () => {
    const built = filesUnder('dist');
    expect(built).toEqual(expect.arrayContaining(['dist/cli.js', 'dist/index.d.ts', 'dist/translate/agent.d.ts', 'dist/translate/client.js', 'dist/translate/route.d.ts']));
    expect(naming(built, AGENT)).toEqual(['dist/translate/agent.js']);
  });
});

describe('subscription logins only', () => {
  it('no file of the tool or the drill holds an API key setting', () => {
    const files = [...filesUnder('src'), ...filesUnder('drill')];
    expect(files).toEqual(expect.arrayContaining(['src/translate/agent.ts', 'src/translate/client.ts', 'drill/arms.ts']));
    expect(naming(files, 'apiKey')).toEqual([]);
  });

  it('no file under src/translate outside lid/ reads the environment', () => {
    // `lid/` reads two variables, `GCO_I18N_GLOTLID_MODEL` and `XDG_CACHE_HOME`, for the path of its own model file.
    const files = filesUnder('src/translate').filter((f) => !f.startsWith('src/translate/lid/'));
    expect(files).toEqual(expect.arrayContaining(['src/translate/agent.ts', 'src/translate/client.ts']));
    // `process.env` and `process[…]`, `env` destructured from `process`, and the `process` module imported. A renamed `process` is not caught.
    const reads = /\bprocess\s*\??\.\s*env\b|\bprocess\s*\[|\benv\b[^;{}]*\}\s*=\s*process\b|['"](?:node:)?process['"]/;
    expect(files.filter((f) => reads.test(readFileSync(path.join(TOOL, f), 'utf8')))).toEqual([]);
  });

  it('the installed agent refuses an API key on claude and on codex when the agent is made, before any call', async () => {
    const { createAgent } = (await loadAgent()) as unknown as { createAgent: (config: unknown) => unknown };
    for (const id of ['claude', 'codex'] as const) {
      const built = (await loadHarness(id))({ auth: 'subscription' });
      expect(() => createAgent({ harnesses: { [id]: built } })).not.toThrow();
      const keyed = { harnesses: { [id]: { ...built, auth: { provider: 'fal', apiKey: 'x' } } } };
      expect(() => createAgent(keyed)).toThrow(`${id} does not accept an API key; it accepts: subscription`);
      // A harness given as the agent 0.3.0 took it, its auth alone, is refused too: nothing is built from a bare setting.
      expect(() => createAgent({ harnesses: { [id]: { auth: 'subscription' } } })).toThrow(`${id} must be passed as its package builds it: ${id}({ auth }) from @galanov-and-co/agent-${id}`);
    }
  });
});
