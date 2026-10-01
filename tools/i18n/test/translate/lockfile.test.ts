import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { FLAG_ABSENT_LOCK, recordedRun } from './recorded.js';

describe('the lockfile with the quality checks absent', () => {
  it('is byte-identical to the fixture recorded before step 16', async () => {
    expect(await recordedRun()).toBe(readFileSync(FLAG_ABSENT_LOCK, 'utf8'));
  });
});
