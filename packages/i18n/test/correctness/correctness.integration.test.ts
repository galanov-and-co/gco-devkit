/** The correctness suite in Node, on Node's registry column. */
import { describe, expect, it } from 'vitest';

import { correctnessPlan, describeSkipped } from './plan.ts';
import { runCorrectness } from './suite.ts';

describe('the correctness suite in Node', () => {
  it('formats every case as the registry resolves it, skipping only the engine’s gaps', () => {
    const { plan, skipped } = correctnessPlan('node');
    const results = runCorrectness(plan);
    console.info(`node: ${results.length} cases over ${plan.languages.length} languages; skipped:\n${describeSkipped(skipped)}`);
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
    // Not vacuous: most of the 216 are formatted here (Node 210, workerd 145 numbers when this was written).
    expect(plan.languages.filter((l) => l.number !== undefined).length).toBeGreaterThan(100);
  });
});

describe('controls', () => {
  it('a proxied language expected at its own tag fails: ace formats numbers as id', () => {
    const { plan } = correctnessPlan('node', ['ace']);
    expect(plan.languages[0]?.number).toBe('id');
    const own = { ...plan, languages: plan.languages.map((l) => ({ ...l, number: 'ace' })) };
    const failed = runCorrectness(own).filter((r) => r.actual !== r.expected);
    expect(failed).toEqual([{ name: 'ace number (ace)', actual: '⁨1.234.567,891⁩', expected: '⁨1,234,567.891⁩' }]);
  });

  it('an always-other language judged by English’s rule fails', () => {
    const { plan } = correctnessPlan('node', ['mi', 'en']);
    const english = plan.languages.find((l) => l.code === 'en')?.plural;
    expect(plan.languages.find((l) => l.code === 'mi')?.plural).toBe('other');
    const wrong = { ...plan, languages: plan.languages.map((l) => (l.code === 'mi' ? { ...l, plural: english } : l)) };
    expect(runCorrectness(wrong).filter((r) => r.actual !== r.expected).map((r) => r.name)).toEqual(['mi plural 1 (en)']);
  });
});
