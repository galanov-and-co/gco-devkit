import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV,
  acceptanceLiveStackTimeoutMs,
} from './live-stack-timeout.js';

describe('acceptanceLiveStackTimeoutMs', () => {
  it('defaults to ten minutes', () => {
    expect(acceptanceLiveStackTimeoutMs({})).toBe(10 * 60_000);
  });

  it('accepts a positive integer minute override', () => {
    expect(
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: '20',
      }),
    ).toBe(20 * 60_000);
  });

  it.each(['0', '-1', '1.5', 'nope'])('rejects invalid value %s', (value) => {
    expect(() =>
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: value,
      }),
    ).toThrow(ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV);
  });

  it('rejects a value whose hook timeout would exceed the runner timer limit', () => {
    expect(() =>
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: '35787',
      }),
    ).toThrow('timer limit');
  });
});
