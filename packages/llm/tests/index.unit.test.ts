import { describe, expect, it } from 'vitest';

import * as pkg from '../src/index.js';

describe('index (public surface)', () => {
  it('exports prompt, classifyError, models, toClaude, toCodex and normalise', () => {
    expect(typeof pkg.prompt).toBe('function');
    expect(typeof pkg.classifyError).toBe('function');
    expect(typeof pkg.models).toBe('function');
    expect(typeof pkg.toClaude).toBe('function');
    expect(typeof pkg.toCodex).toBe('function');
    expect(typeof pkg.normalise).toBe('function');
  });

  it('models() is reachable from the package entry point', () => {
    expect(pkg.models('retrieval')).toHaveLength(2);
  });
});
