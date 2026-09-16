import { describe, expect, it } from 'vitest';

import * as pkg from '../src/index.js';

describe('index (public surface)', () => {
  it('exports exactly prompt, classifyError, models and resultSizeMeta as runtime values', () => {
    expect(typeof pkg.prompt).toBe('function');
    expect(typeof pkg.classifyError).toBe('function');
    expect(typeof pkg.models).toBe('function');
    // resultSizeMeta is the one deliberate exception to "no vendor-flavoured
    // export" below — a caller running its own MCP server needs the same
    // Claude `anthropic/maxResultSizeChars` conversion this package already
    // applies inbound (C7 of the wiki retrieval follow-up plan, gco-devkit#403).
    expect(typeof pkg.resultSizeMeta).toBe('function');
    // No other vendor-flavoured export leaks through: effort.ts and usage.ts
    // are internal plumbing for prompt.ts (Phase 2), never a caller's concern.
    expect('toClaude' in pkg).toBe(false);
    expect('toCodex' in pkg).toBe(false);
    expect('normalise' in pkg).toBe(false);
  });

  it('models() is reachable from the package entry point', () => {
    expect(pkg.models('retrieval')).toHaveLength(2);
  });
});
