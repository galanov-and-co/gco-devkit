import { describe, expect, it } from 'vitest';

import { resolutionPerformed } from '../src/pnpm-output.js';

describe('pnpm resolution evidence', () => {
  it('accepts actual resolution progress from both tested pnpm 11 minors', () => {
    expect(
      resolutionPerformed(
        'Progress: resolved 1, reused 0, downloaded 0, added 0\n' +
          'Progress: resolved 5, reused 0, downloaded 0, added 0, done\n',
      ),
    ).toBe(true);
  });

  it('rejects the no-op emitted with or without a copied lockfile', () => {
    expect(resolutionPerformed('Already up to date\nDone in 161ms using pnpm v11.28.5\n')).toBe(false);
    expect(resolutionPerformed('Already up to date\nDone in 129ms using pnpm v11.1.2\n')).toBe(false);
  });

  it('rejects a skipped resolution even if a progress counter was printed', () => {
    expect(
      resolutionPerformed(
        'Lockfile is up to date, resolution step is skipped\n' +
          'Progress: resolved 1, reused 0, downloaded 0, added 0\n',
      ),
    ).toBe(false);
    expect(resolutionPerformed('Done in 150ms using pnpm v11.28.5\n')).toBe(false);
    // pnpm 11.28.11's whole output for a lockfile-only install after a full one.
    expect(
      resolutionPerformed('Scope: all 4 workspace projects\nDone in 424ms using pnpm v11.28.11\n'),
    ).toBe(false);
  });
});
