import { describe, expect, it } from 'vitest';

// Throwaway: a red default-suite assertion so a test shard fails on a create-gco-app Renovate branch. Never merged.
describe('stop-job proof', () => {
  it('fails on purpose', () => {
    expect(1).toBe(2);
  });
});
