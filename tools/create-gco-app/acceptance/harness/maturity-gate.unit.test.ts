import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV,
  acceptanceMinimumReleaseAge,
} from './maturity-gate.js';

describe('acceptanceMinimumReleaseAge', () => {
  it('keeps the established zero-minute default when no override is set', () => {
    expect(acceptanceMinimumReleaseAge({})).toBe(0);
  });

  it('accepts an explicit nonzero minute floor for a frozen acceptance run', () => {
    expect(acceptanceMinimumReleaseAge({ [ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV]: '60' })).toBe(60);
  });

  it.each(['', '-1', '1.5', 'one', ' 60', '60 '])('rejects an invalid value: %j', (value) => {
    expect(() => acceptanceMinimumReleaseAge({ [ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV]: value })).toThrow(
      /GCO_ACCEPTANCE_MINIMUM_RELEASE_AGE must be a non-negative integer/,
    );
  });
});
