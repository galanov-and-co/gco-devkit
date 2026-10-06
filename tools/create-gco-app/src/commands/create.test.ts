import { describe, expect, it } from 'vitest';
import { DEFAULT_I18N } from '../manifest/read.js';
import { resolveMaxTier } from './create.js';

describe('--max-tier', () => {
  it.each(['0', '1', '2', '3'])('resolves %s to that tier, the rest of the block as the default', (value) => {
    expect(resolveMaxTier(value)).toEqual({ ...DEFAULT_I18N, maxTier: Number(value) });
  });

  it('resolves to the default block when the flag is absent', () => {
    expect(resolveMaxTier(undefined)).toEqual(DEFAULT_I18N);
  });

  it('hands out a block of its own, so a caller cannot change the default', () => {
    expect(resolveMaxTier(undefined)).not.toBe(DEFAULT_I18N);
  });

  it.each([
    ['a tier above the highest', '4'],
    ['a negative tier', '-1'],
    ['a word', 'all'],
    ['an empty value', ''],
    ['a fraction', '1.5'],
    ['two digits', '01'],
    ['a padded tier', ' 1'],
  ])('refuses %s, quoting what it was given', (_kind, value) => {
    expect(() => resolveMaxTier(value)).toThrow(
      new Error(`--max-tier must be 0, 1, 2 or 3; got "${value}".`),
    );
  });
});
