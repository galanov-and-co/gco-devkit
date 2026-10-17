// What the edge build exports and refuses, inside `workerd` (RFC §6): the same entry a Worker's bundler resolves
// the package to.
import * as edge from '@galanov-and-co/agent';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { pi } from '@galanov-and-co/agent-pi';

import { EDGE_TMP_ROOT, edgeRegistry } from '../../../agent/src/registry.edge.js';
import { RunFolder } from '../../../agent/src/run-folder.js';
import { edgeFiles } from '../../src/env-edge.js';

const withPi = { pi: pi({ auth: { provider: 'fal', apiKey: 'a-key' } }) } as const;

const CATEGORIES =
  'orchestration, planning, implementation, review, max, high, medium, basic, retrieval, image-high';

describe('the edge build in workerd', () => {
  it('runs where there is no Node process to spawn from', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
  });

  it('has the globals the Pi adapter uses beyond the scanned imports', () => {
    expect(typeof Buffer.from).toBe('function');
    expect(typeof setImmediate).toBe('function');
  });

  it('exports createAgent, models and the presets, and no eventLogDir', () => {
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
    // No category names Pi, so a Pi-only agent is refused on the server's table too: the edge table is read itself.
    const rows = Object.values(edgeRegistry.routes);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.kind === 'text').flatMap((row) => row.cells)).toEqual([]);
    const agent = edge.createAgent({ harnesses: withPi });
    expect(() => agent.run({ input: 'x', model: 'review' })).toThrow(
      /^review has no model for this agent's harnesses$/,
    );
  });

  it('models() reads the edge table: every category a key, cells only under image-high', () => {
    const all = edge.models();
    expect(Object.keys(all)).toEqual(Object.keys(edgeRegistry.table));
    expect(Object.keys(all).join(', ')).toBe(CATEGORIES);
    const image = {
      kind: 'media',
      cells: [
        { harness: 'pi', id: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
      ],
    };
    for (const [name, row] of Object.entries(all))
      expect(row, name).toEqual(name === 'image-high' ? image : { kind: 'text', cells: [] });
    expect(edge.models(['review', 'image-high'])).toEqual({
      review: { kind: 'text', cells: [] },
      'image-high': image,
    });
    expect(edge.models([])).toEqual({});
  });

  it('models() is frozen at the edge too, and refuses a name that is no category', () => {
    const all = edge.models();
    for (const part of [all, all.review, all.review.cells, all['image-high'].cells[0]])
      expect(Object.isFrozen(part)).toBe(true);
    expect(() => {
      (all['image-high'].cells[0] as { harness: string }).harness = 'changed';
    }).toThrow(TypeError);
    expect(() => {
      (all.review as { kind: string }).kind = 'media';
    }).toThrow(TypeError);
    expect(() => edge.models(['image-high', 'toString'])).toThrow(
      `toString is not a category: the categories are ${CATEGORIES}`,
    );
  });

  it('writes a run folder on the edge file system: a file part named `a%41` is not `aA`', () => {
    // What the package's `pi()` hands every agent. With `node:fs` given the path as it is, the runtime would store `1-aA`.
    const folder = new RunFolder(`${EDGE_TMP_ROOT}/agent-refusals-test`, 'run', edgeFiles);
    expect(folder.write('a%41', new Uint8Array([120]))).toBe(`${folder.path}/1-a%41`);
    // The runtime's own listing: the name as it was spelled.
    expect(readdirSync(folder.path)).toEqual(['1-a%41']);
  });

  it('accepts Pi on an API key', () => {
    expect(() => edge.createAgent({ harnesses: withPi })).not.toThrow();
  });
});
