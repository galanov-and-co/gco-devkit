/**
 * pnpm leads a failed resolution with progress counters and puts the diagnosis
 * further down, so "the first non-empty line" reports noise. Observed live:
 * `NEEDED — … fails: Progress: resolved 1, reused 0, downloaded 0, added 0`.
 */

import { describe, expect, it } from 'vitest';

import { diagnosticLine } from '../src/check.js';

describe('diagnosticLine', () => {
  it('skips the progress chatter and reports the peer failure with its detail', () => {
    const output = [
      'Progress: resolved 1, reused 0, downloaded 0, added 0',
      'Progress: resolved 812, reused 0, downloaded 0, added 0',
      ' ERR_PNPM_PEER_DEP_ISSUES  Unmet peer dependencies',
      '.                                        ',
      '└─┬ react-native-css-interop 0.2.6',
      '  └── ✕ unmet peer tailwindcss@~3: found 4.1.18',
    ].join('\n');
    expect(diagnosticLine(output)).toBe(
      'ERR_PNPM_PEER_DEP_ISSUES  Unmet peer dependencies — └── ✕ unmet peer tailwindcss@~3: found 4.1.18',
    );
  });

  it('falls back to the first line that is not progress chatter', () => {
    expect(diagnosticLine('Progress: resolved 1\nsomething else broke\n')).toBe(
      'something else broke',
    );
  });

  it('says so when there is no output at all', () => {
    expect(diagnosticLine('')).toBe('(no output)');
  });
});
