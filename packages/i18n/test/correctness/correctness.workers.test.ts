/** The correctness suite inside workerd, on the plan `vitest.workers.config.ts` builds from the workerd column. */
import { describe, expect, inject, it } from 'vitest';

import { describeSkipped } from './plan.ts';
import type { SkippedSet } from './plan.ts';
import { runCorrectness } from './suite.ts';
import type { CorrectnessPlan } from './suite.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    correctness: { plan: CorrectnessPlan; skipped: SkippedSet[] };
  }
}

describe('the correctness suite in workerd', () => {
  it('formats every case as the registry resolves it, skipping only the engine’s gaps', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
    const { plan, skipped } = inject('correctness');
    const results = runCorrectness(plan);
    console.info(`workerd: ${results.length} cases over ${plan.languages.length} languages; skipped:\n${describeSkipped(skipped)}`);
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
    // Not vacuous: most of the 216 are formatted here (Node 210, workerd 145 numbers when this was written).
    expect(plan.languages.filter((l) => l.number !== undefined).length).toBeGreaterThan(100);
  });
});
