import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_CONCURRENT_LANES_ENV,
  ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV,
  ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV,
  acceptanceLiveStackBuildConcurrency,
  acceptanceLiveStackTimeoutMs,
} from './live-stack-timeout.js';

describe('acceptanceLiveStackTimeoutMs', () => {
  it('defaults to twenty minutes', () => {
    expect(acceptanceLiveStackTimeoutMs({})).toBe(20 * 60_000);
  });

  it('accepts a positive integer minute override', () => {
    expect(
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: '30',
      }),
    ).toBe(30 * 60_000);
  });

  it.each(['0', '-1', '1.5', 'nope'])('rejects invalid value %s', (value) => {
    expect(() =>
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: value,
      }),
    ).toThrow(ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV);
  });

  it('gives each concurrent lane twenty minutes by default', () => {
    expect(acceptanceLiveStackTimeoutMs({ [ACCEPTANCE_CONCURRENT_LANES_ENV]: '2' })).toBe(
      40 * 60_000,
    );
  });

  it('lets an explicit minute value win over the lane count', () => {
    expect(
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_CONCURRENT_LANES_ENV]: '2',
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: '25',
      }),
    ).toBe(25 * 60_000);
  });

  it.each(['', '0', '-1', '1.5', '100', 'two'])('rejects lane count %j', (value) => {
    expect(() =>
      acceptanceLiveStackTimeoutMs({ [ACCEPTANCE_CONCURRENT_LANES_ENV]: value }),
    ).toThrow(ACCEPTANCE_CONCURRENT_LANES_ENV);
  });

  it('rejects a value whose hook timeout would exceed the runner timer limit', () => {
    expect(() =>
      acceptanceLiveStackTimeoutMs({
        [ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV]: '35787',
      }),
    ).toThrow('timer limit');
  });
});

describe('acceptanceLiveStackBuildConcurrency', () => {
  it('defaults to one image at a time', () => {
    expect(acceptanceLiveStackBuildConcurrency({})).toBe(1);
  });

  it('accepts a positive integer override', () => {
    expect(
      acceptanceLiveStackBuildConcurrency({
        [ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV]: '3',
      }),
    ).toBe(3);
  });

  it.each(['0', '-1', '1.5', 'nope', ''])('rejects invalid value %j', (value) => {
    expect(() =>
      acceptanceLiveStackBuildConcurrency({
        [ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV]: value,
      }),
    ).toThrow(ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV);
  });
});
