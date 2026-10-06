/** The correctness suite in Node, on Node's registry column. */
import { describe, expect, it } from 'vitest';

import { correctnessPlan } from './plan.ts';
import { describeLoaded, describeSkipped } from './report.ts';
import { runCorrectness } from './suite.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

describe('the correctness suite in Node', () => {
  it('formats every case as the registry resolves it, loading the engine’s gaps through FormatJS', () => {
    const { plan, skipped } = correctnessPlan('node');
    const results = runCorrectness(plan);
    console.info(`node: ${results.length} cases over ${plan.languages.length} languages; skipped:\n${describeSkipped(skipped)}\n${describeLoaded(plan)}`);
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
    // Not vacuous: most of the 216 are formatted here (Node 210, workerd 145 numbers when this was written).
    expect(plan.languages.filter((l) => l.number !== undefined).length).toBeGreaterThan(100);
    // Node's own gaps load (Step 6): `ht`'s number and date among them, and nothing is left to skip.
    expect(results.filter((r) => /^ht (number|date) \(/.test(r.name)).map((r) => r.name)).toEqual(['ht number (ht, FormatJS)', 'ht date (ht, FormatJS)']);
    expect(skipped).toEqual([]);
    expect(results.find((r) => r.name.startsWith('he list'))).toEqual({ name: 'he list (he, native)', actual: 'A ו-B', expected: 'A ו-B' });
    // Every case in one test: 4.1 s on a CI runner, near the 5 s default.
  }, WALK_TIMEOUT_MS);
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

  it('an engine that does not claim a language its committed record says it claims is held to the plural locale', () => {
    // Playwright's Linux WebKit, against the macOS record (decisions.md PD-70): the record claims iu, the port does not.
    const { plan } = correctnessPlan('webkit', ['iu']);
    expect(plan.languages[0]?.plural).toMatchObject({ locale: 'iu', unclaimed: 'sat' });
    const Real = Intl.PluralRules;
    class Unclaiming extends Real {
      constructor(locales?: string | readonly string[], options?: Intl.PluralRulesOptions) {
        super(locales === 'iu' ? 'en' : locales, options);
      }
      static override supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: 'lookup' | 'best fit' }): string[] {
        return Real.supportedLocalesOf(locales, options).filter((tag) => tag !== 'iu');
      }
    }
    const intl = Intl as { PluralRules: typeof Intl.PluralRules };
    intl.PluralRules = Unclaiming as unknown as typeof Intl.PluralRules;
    try {
      const results = runCorrectness(plan).filter((r) => r.name.startsWith('iu plural'));
      expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
      expect(results.find((r) => r.name === 'iu plural 2 (sat)')?.actual).toBe('two');
    } finally {
      intl.PluralRules = Real;
    }
  });

  it('a loaded set held to another language’s FormatJS output fails, naming language and case', () => {
    const { plan } = correctnessPlan('node', ['ht']);
    const date = plan.languages[0]?.date;
    if (typeof date !== 'object') throw new Error(`ht's date is not loaded in Node: ${JSON.stringify(date)}`);
    const wrong = { ...plan, languages: plan.languages.map((l) => ({ ...l, date: { ...date, expected: 'January 15, 2026' } })) };
    expect(runCorrectness(wrong).filter((r) => r.actual !== r.expected).map((r) => r.name)).toEqual([`ht date (${date.locale}, FormatJS)`]);
  });

  it('the he list expected as ICU prints it on the FormatJS path fails', () => {
    const { plan } = correctnessPlan('chromium', ['he']);
    expect(plan.languages[0]?.list?.expected).toBe('A וB');
    const wrong = { ...plan, languages: plan.languages.map((l) => ({ ...l, list: { locale: 'he', expected: 'A ו-B' } })) };
    expect(runCorrectness(wrong).filter((r) => r.actual !== r.expected).map((r) => r.name)).toEqual(['he list (he, FormatJS)']);
  });
});
