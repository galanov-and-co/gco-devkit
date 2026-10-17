// `pi()` through the core's edge entry (RFC §6, D17 R2): how the package resolves under `workerd`, what the edge
// build refuses beside it, and where a run's folder is. On Node here; `tests/workers/` runs the same in `workerd`.
import { existsSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as edge from '../../../agent/src/edge.js';
import { fakeClaude, fakeCodex } from '../../../agent/tests/fake/built.js';
import { pi } from '../../src/edge.js';
import { answering } from '../fake/pi-mock.js';

const MODEL = { harness: 'pi', id: 'openai/gpt-5-nano' } as const;
const withPi = { pi: pi({ auth: { provider: 'fal', apiKey: 'a-key' } }) } as const;

interface PackageJson {
  readonly exports: Readonly<Record<string, unknown>>;
}

describe('the package’s exports', () => {
  it('resolve it to the edge build under workerd, and name that build as ./edge', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as PackageJson;
    expect(pkg.exports).toEqual({
      '.': {
        workerd: { types: './dist/edge.d.ts', default: './dist/edge.js' },
        types: './dist/index.d.ts',
        default: './dist/index.js',
      },
      './edge': { types: './dist/edge.d.ts', default: './dist/edge.js' },
    });
    // The first condition that matches wins, so `workerd` comes before the server's `types`: TypeScript under that
    // condition is given the edge build's types (tests/workers/types.integration.test.ts).
    expect(Object.keys(pkg.exports['.'] as object)).toEqual(['workerd', 'types', 'default']);
  });

  it('builds Pi for the edge with the file system a run folder is written on', () => {
    expect(withPi.pi).toMatchObject({ id: 'pi', build: 'edge' });
    expect(typeof withPi.pi.adapter).toBe('function');
    expect(typeof withPi.pi.files?.writeFileSync).toBe('function');
  });
});

describe('createAgent in the edge build', () => {
  it('refuses Claude, naming what it needs', () => {
    expect(() =>
      edge.createAgent({ harnesses: { ...withPi, claude: fakeClaude({ build: 'edge' }).harness } }),
    ).toThrow(
      'claude is not available in the edge build: it needs Node and the Claude Code binary',
    );
  });

  it('refuses Codex, naming what it needs', () => {
    expect(() =>
      edge.createAgent({ harnesses: { ...withPi, codex: fakeCodex({ build: 'edge' }).harness } }),
    ).toThrow('codex is not available in the edge build: it needs Node and the Codex binary');
  });

  it('refuses a category: the edge table has no cell for it', () => {
    const agent = edge.createAgent({ harnesses: withPi });
    expect(() => agent.run({ input: 'x', model: 'review' })).toThrow(
      /^review has no model for this agent's harnesses$/,
    );
  });

  it('accepts Pi on an API key', () => {
    expect(() => edge.createAgent({ harnesses: withPi })).not.toThrow();
  });
});

describe('a run through the edge entry', () => {
  // The entry's root is fixed at `/tmp`, and `pi()` makes its adapter on it, so this case
  // cannot take a root of its own: it removes its run folder, and `/tmp/agent` too when the case made it.
  const made: string[] = [];
  let hadAgentDir = true;
  beforeEach(() => {
    hadAgentDir = existsSync('/tmp/agent');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    if (!hadAgentDir)
      try {
        // Only an empty directory goes: another process's run folder keeps it.
        rmdirSync('/tmp/agent');
      } catch {
        // not empty, or already gone
      }
  });

  it('writes an input file part under /tmp/agent/<runId>/ and tells the model where it is', async () => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(await new Request(input, init).text());
      return new Response(answering('x', 'READ').response.body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const data = new TextEncoder().encode('the notes');
    const run = edge.createAgent({ harnesses: withPi }).run({
      input: [
        { type: 'text', text: 'Read the file.' },
        { type: 'file', name: 'notes.txt', data },
      ],
      model: MODEL,
      tooling: 'none',
    });
    const folder = `/tmp/agent/${run.runId}`;
    made.push(folder);
    let last: { type: string } | undefined;
    for await (const event of run) last = event;

    expect(last).toMatchObject({ type: 'done', text: 'READ' });
    expect(readFileSync(`${folder}/1-notes.txt`, 'utf8')).toBe('the notes');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(`The file notes.txt is at ${folder}/1-notes.txt`);
  });
});
