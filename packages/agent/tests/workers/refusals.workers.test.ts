// What the edge build exports and refuses, inside `workerd` (RFC §6): the same entry a Worker's bundler resolves
// the package to.
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import * as edge from '../../src/edge.js';
import { edgeInternals, edgeRegistry } from '../../src/registry.edge.js';
import { RunFolder } from '../../src/run-folder.js';

const withPi = { pi: { auth: { provider: 'fal', apiKey: 'a-key' } } } as const;

describe('the edge build in workerd', () => {
  it('runs where there is no Node process to spawn from', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
  });

  it('has the globals the Pi adapter uses beyond the scanned imports', () => {
    expect(typeof Buffer.from).toBe('function');
    expect(typeof setImmediate).toBe('function');
  });

  it('exports createAgent and the presets, and no eventLogDir', () => {
    expect(Object.keys(edge).sort()).toEqual([
      'builtin',
      'createAgent',
      'defineTool',
      'imageTools',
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

  it('writes a run folder on the edge file system: a file part named `a%41` is not `aA`', () => {
    // What the entry hands every agent. With `node:fs` given the path as it is, the runtime would store `1-aA`.
    const folder = new RunFolder(
      `${edgeInternals.tmpRoot}/agent-refusals-test`,
      'run',
      edgeInternals.files,
    );
    expect(folder.write('a%41', new Uint8Array([120]))).toBe(`${folder.path}/1-a%41`);
    // The runtime's own listing: the name as it was spelled.
    expect(readdirSync(folder.path)).toEqual(['1-a%41']);
  });

  it('accepts Pi on an API key', () => {
    expect(() => edge.createAgent({ harnesses: withPi })).not.toThrow();
  });
});
