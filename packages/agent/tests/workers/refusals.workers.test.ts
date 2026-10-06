// What the edge build exports and refuses, inside `workerd` (RFC §6): the same entry a Worker's bundler resolves
// the package to.
import { describe, expect, it } from 'vitest';

import * as edge from '../../src/edge.js';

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
    const agent = edge.createAgent({ harnesses: withPi });
    expect(() => agent.run({ input: 'x', model: 'review' })).toThrow(/review/);
  });

  it('accepts Pi on an API key', () => {
    expect(() => edge.createAgent({ harnesses: withPi })).not.toThrow();
  });
});
