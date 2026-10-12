// The edge entry (dist/edge.js, RFC §6): what it exports, what its registry carries, what it refuses, and where its
// run folder is. On Node here; `tests/workers/` runs the same entry in `workerd`.
import { existsSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { routingTable } from '../../src/declarations/routing.js';
import * as edge from '../../src/edge.js';
import { EDGE_TMP_ROOT, edgeRegistry } from '../../src/registry.edge.js';
import { answering } from '../fake/pi-mock.js';

const MODEL = { harness: 'pi', id: 'openai/gpt-5-nano' } as const;
const withPi = { pi: { auth: { provider: 'fal', apiKey: 'a-key' } } } as const;

interface PackageJson {
  readonly exports: Readonly<Record<string, unknown>>;
}

describe('the edge entry’s exports', () => {
  it('are builtin, createAgent, defineTool, imageTools, models, onEvent, sessionTools and taskTools, and no eventLogDir', () => {
    expect(Object.keys(edge).sort()).toEqual([
      'builtin',
      'createAgent',
      'defineTool',
      'imageTools',
      'models',
      'onEvent',
      'sessionTools',
      'taskTools',
    ]);
  });

  it('package.json resolves the package to the edge build under workerd, and names it as ./edge', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as PackageJson;
    expect(pkg.exports).toEqual({
      '.': {
        types: './dist/server.d.ts',
        workerd: { types: './dist/edge.d.ts', default: './dist/edge.js' },
        default: './dist/server.js',
      },
      './edge': { types: './dist/edge.d.ts', default: './dist/edge.js' },
      // G2: the fakes and an agent on them, on the server build.
      './testing': { types: './dist/testing.server.d.ts', default: './dist/testing.server.js' },
    });
    // The first condition that matches wins, so `workerd` comes before the server's `types`: TypeScript under that
    // condition is given the edge build's types (tests/workers/types.integration.test.ts).
    expect(Object.keys(pkg.exports['.'] as object)).toEqual(['workerd', 'types', 'default']);
  });
});

describe('the edge entry’s models()', () => {
  it('holds every category of the table module, with cells only under image-high', () => {
    const all = edge.models();
    expect(Object.keys(all)).toEqual(Object.keys(routingTable));
    for (const [name, row] of Object.entries(all)) {
      expect(row.kind, name).toBe(routingTable[name as keyof typeof routingTable].kind);
      expect(row.cells.length > 0, name).toBe(name === 'image-high');
    }
    expect(all['image-high'].cells).toEqual([
      { harness: 'pi', id: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
    ]);
    expect(Object.isFrozen(all.review.cells)).toBe(true);
  });
});

describe('the edge registry', () => {
  it('is the edge build with one adapter and one provider', () => {
    expect(edgeRegistry.build).toBe('edge');
    expect(Object.keys(edgeRegistry.adapters)).toEqual(['pi']);
    expect(edgeRegistry.providers.map((provider) => provider.id)).toEqual(['fal']);
  });

  it('routes no text category: every row is left with no cell', () => {
    const rows = Object.values(edgeRegistry.routes);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.kind === 'text').flatMap((row) => row.cells)).toEqual([]);
  });

  it('keeps its run folders under /tmp', () => {
    expect(EDGE_TMP_ROOT).toBe('/tmp');
  });
});

describe('createAgent in the edge build', () => {
  it('refuses Claude, naming what it needs', () => {
    expect(() =>
      edge.createAgent({ harnesses: { claude: { auth: 'subscription' } } as never }),
    ).toThrow(
      'claude is not available in the edge build: it needs Node and the Claude Code binary',
    );
  });

  it('refuses Codex, naming what it needs', () => {
    expect(() =>
      edge.createAgent({ harnesses: { codex: { auth: 'subscription' } } as never }),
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
  // The entry's root is fixed at `/tmp`, and its Pi adapter is made on it when the module loads, so this case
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
