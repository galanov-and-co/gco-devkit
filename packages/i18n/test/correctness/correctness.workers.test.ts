/** The correctness suite inside workerd, on the plan `vitest.workers.config.ts` builds from the workerd column. */
import { describe, expect, inject, it } from 'vitest';

import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import type { SkippedSet } from './plan.ts';
import { describeLoaded, describeSkipped, tier1Misses } from './report.ts';
import { runCorrectness } from './suite.ts';
import type { CorrectnessPlan } from './suite.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    correctness: { plan: CorrectnessPlan; skipped: SkippedSet[] };
  }
}

describe('the correctness suite in workerd', () => {
  it('formats every case as the registry resolves it, loading the engine’s gaps through FormatJS', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
    const { plan, skipped } = inject('correctness');
    const results = runCorrectness(plan);
    console.info(`workerd: ${results.length} cases over ${plan.languages.length} languages; skipped:\n${describeSkipped(skipped)}\n${describeLoaded(plan)}`);
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
    // Not vacuous: most of the 216 are formatted here (Node 210, workerd 145 numbers when this was written).
    expect(plan.languages.filter((l) => l.number !== undefined).length).toBeGreaterThan(100);
    expect(tier1Misses(results)).toEqual([]);
    expect(skipped).toEqual([]);
    expect(results.find((r) => r.name.startsWith('he list'))).toEqual({ name: 'he list (he, native)', actual: 'A ו-B', expected: 'A ו-B' });
    // Every case in one test: 3.9 s alone on a laptop, past the 5 s default under a concurrent build.
  }, WALK_TIMEOUT_MS);
});
