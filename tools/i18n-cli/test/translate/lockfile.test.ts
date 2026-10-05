import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { NO_QUALITY_CHECKS_LOCK, recordedRun } from './recorded.js';

describe('the recorded lockfile', () => {
  it('is byte-identical to the fixture recorded before step 16', async () => {
    expect(await recordedRun()).toBe(readFileSync(NO_QUALITY_CHECKS_LOCK, 'utf8'));
  });
});
