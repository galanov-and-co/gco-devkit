/**
 * The guards on the tool's one optional peer, `@galanov-and-co/agent`: what the manifest declares, that the workspace
 * agent is inside the declared range, that the built tool names the package in its loader alone, and that no call
 * can be billed to an API key. They read the manifest, the built `dist` and the installed package; none starts a run.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadAgent, peerRange } from '../../src/translate/agent.js';

const TOOL = path.resolve(import.meta.dirname, '..', '..');
const AGENT = '@galanov-and-co/agent';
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

describe('the manifest', () => {
  const manifest = json<Record<'dependencies' | 'devDependencies' | 'peerDependencies', Record<string, string>> & { peerDependenciesMeta: unknown }>('package.json');

  it('names no model layer among the dependencies a product installs with the tool', () => {
    const layer = (name: string) => name === AGENT || name === '@galanov-and-co/llm' || /^@(anthropic-ai|openai|earendil-works)\//.test(name);
    expect(Object.keys(manifest.dependencies).length).toBeGreaterThan(0);
    expect(Object.keys(manifest.dependencies).filter(layer)).toEqual([]);
  });

  it('declares the agent as an optional peer on a workspace caret range, and installs it for the tests', () => {
    expect(Object.keys(manifest.peerDependencies)).toEqual([AGENT]);
    expect(manifest.peerDependencies[AGENT]).toMatch(/^workspace:\^\d+\.\d+\.\d+( \|\| \^\d+\.\d+\.\d+)*$/);
    expect(manifest.peerDependenciesMeta).toEqual({ [AGENT]: { optional: true } });
    expect(manifest.devDependencies[AGENT]).toBe('workspace:^');
  });

  it("holds a peer range the workspace agent's version is inside", () => {
    const { version } = json<{ version: string }>(`node_modules/${AGENT}/package.json`);
    const range = peerRange();
    expect(inside(version, range), `${AGENT} ${version} is outside i18n-cli's peer range ${range}: widen the range and release i18n-cli first, then merge the agent's release`).toBe(true);
  });

  it('reads a range as pnpm does: inside from the floor up to the next breaking version, and each side of a widened range', () => {
    expect(['0.3.0', '0.3.9', '0.2.9', '0.4.0', '1.3.0'].map((v) => inside(v, '^0.3.0'))).toEqual([true, true, false, false, false]);
    expect(['0.3.1', '0.4.0', '0.5.0'].map((v) => inside(v, '^0.3.0 || ^0.4.0'))).toEqual([true, true, false]);
    expect(['1.2.3', '1.9.0', '1.2.2', '2.0.0'].map((v) => inside(v, '^1.2.3'))).toEqual([true, true, false, false]);
    expect(() => inside('0.3.0', '>=0.3.0')).toThrow('>=0.3.0 is not read here');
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

  it('the installed agent refuses an API key on claude and on codex when the agent is made, before any call', async () => {
    const { createAgent } = (await loadAgent()) as unknown as { createAgent: (config: unknown) => unknown };
    for (const id of ['claude', 'codex']) {
      const keyed = { harnesses: { [id]: { auth: { provider: 'fal', apiKey: 'x' } } } };
      expect(() => createAgent(keyed)).toThrow(`${id} does not accept an API key; it accepts: subscription`);
    }
  });
});
