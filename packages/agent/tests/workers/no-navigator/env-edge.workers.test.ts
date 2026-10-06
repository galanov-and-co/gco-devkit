// Pi's edge environment in a Worker that has no global `navigator` (`compatibility_flags: ["no_global_navigator"]`,
// tests/workers/no-navigator/wrangler.jsonc). src/runtime-fs.ts tells how the runtime reads a path from the file
// system itself, so one spelled name is one entry here as well: the cases of tests/workers/env-edge.cases.ts, and
// the two spellings a file URL reads as one.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { EdgeExecutionEnv } from '../../../src/harnesses/pi/env-edge.js';
import { edgeInternals } from '../../../src/registry.edge.js';
import { RunFolder } from '../../../src/run-folder.js';
import { pathsAreUrls } from '../../../src/runtime-fs.js';
import { envEdgeCases } from '../env-edge.cases.js';

const ROOT = '/tmp/agent-env-edge-no-navigator-test';
const context = BACKGROUND_CONTEXT;

describe('a Worker without a global navigator', () => {
  it('has no navigator, and its node:fs reads a path as a file URL all the same', () => {
    expect(typeof (globalThis as { navigator?: unknown }).navigator).toBe('undefined');
    // What src/runtime-fs.ts rests on: an escaped dot is the directory itself, and no entry of that name is listed.
    expect(lstatSync('/%2e').isDirectory()).toBe(true);
    expect(lstatSync('/%2E').isDirectory()).toBe(true);
    expect(readdirSync('/')).toEqual(['bundle', 'tmp', 'dev']);
    expect(pathsAreUrls()).toBe(true);
  });

  it('`a b` and `a%20b` are two files, each with its own content', async () => {
    const dir = `${ROOT}/two-spellings`;
    mkdirSync(dir, { recursive: true });
    const env = new EdgeExecutionEnv({ cwd: dir, tmp: '/tmp' });
    expect((await env.writeFile('a b', 'SPACE', context)).ok).toBe(true);
    expect((await env.writeFile('a%20b', 'ESCAPE', context)).ok).toBe(true);
    expect(await env.readTextFile('a b', context)).toMatchObject({ value: 'SPACE' });
    expect(await env.readTextFile('a%20b', context)).toMatchObject({ value: 'ESCAPE' });
    const listed = await env.listDir('.', context);
    expect(listed.ok && listed.value.map((entry) => entry.name).sort()).toEqual(['a b', 'a%20b']);
    // The runtime's own names for the two.
    expect(readdirSync(dir).sort()).toEqual(['a%20b', 'a%2520b']);
  });

  it('a run folder on what the edge entry supplies writes `a%41` under that name, not as `aA`', () => {
    const folder = new RunFolder(ROOT, 'run', edgeInternals.files);
    const file = folder.write('a%41', new Uint8Array([120]));
    expect(file).toBe(`${ROOT}/agent/run/1-a%41`);
    // The runtime lists it as it is spelled; with the path given raw it would be `1-aA`.
    expect(readdirSync(folder.path)).toEqual(['1-a%41']);
  });
});

describe('Pi’s edge environment, in workerd without a global navigator', () => {
  envEdgeCases(
    () => {
      mkdirSync(`${ROOT}/cases`, { recursive: true });
      return `${ROOT}/cases`;
    },
    { runtime: 'workerd' },
  );
});
