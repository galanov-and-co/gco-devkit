/** The correctness suite in Node, on Node's registry column. */
import { describe, expect, it } from 'vitest';

import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { correctnessPlan } from './plan.ts';
import { portUnclaimed } from './port.ts';
import { describeLoaded, describeSkipped } from './report.ts';
import { runCorrectness } from './suite.ts';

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

/**
 * `run` under an `Intl.PluralRules` that does not claim `unclaimed` and selects `as[tag]`'s category for `tag`: an
 * engine whose plural data is not what the committed record the plan was built from says.
 */
function withPluralRules<R>(unclaimed: readonly string[], as: Readonly<Record<string, string>>, run: () => R): R {
  const Real = Intl.PluralRules;
  class Stub extends Real {
    constructor(locales?: string | readonly string[], options?: Intl.PluralRulesOptions) {
      super(typeof locales === 'string' ? (as[locales] ?? locales) : locales, options);
    }
    static override supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: 'lookup' | 'best fit' }): string[] {
      return Real.supportedLocalesOf(locales, options).filter((tag) => !unclaimed.includes(tag));
    }
  }
  const intl = Intl as { PluralRules: typeof Intl.PluralRules };
  intl.PluralRules = Stub as unknown as typeof Intl.PluralRules;
  try {
    return run();
  } finally {
    intl.PluralRules = Real;
  }
}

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
    const results = withPluralRules(['iu'], { iu: 'en' }, () => runCorrectness(plan)).filter((r) => r.name.startsWith('iu plural'));
    expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
    expect(results.find((r) => r.name === 'iu plural 2 (sat)')?.actual).toBe('two');
  });

  it('an engine that claims a language is held to the language’s own rules, not to its plural locale’s', () => {
    // An engine whose sat selects as English does: iu, which it claims, still selects two for 2.
    const { plan } = correctnessPlan('node', ['iu']);
    const results = withPluralRules([], { sat: 'en' }, () => runCorrectness(plan)).filter((r) => r.name.startsWith('iu plural 2 '));
    expect(results).toEqual([{ name: 'iu plural 2 (iu)', actual: 'two', expected: 'two' }]);
  });

  it('an engine that does not claim a language with no plural locale fails the language’s plural claim', () => {
    // ru has no plural locale: every probed engine claims it. Unclaimed, the runtime and the engine both select with
    // the default locale (other for 2, where Russian selects few), so comparing the two could not fail.
    const { plan } = correctnessPlan('webkit', ['ru']);
    expect(plan.languages[0]?.plural).toMatchObject({ locale: 'ru' });
    expect(plan.languages[0]?.plural).not.toHaveProperty('unclaimed');
    const results = withPluralRules(['ru'], { ru: 'en' }, () => runCorrectness(plan)).filter((r) => r.name.startsWith('ru plural'));
    expect(results).toEqual([{ name: 'ru plural claim (ru)', actual: 'not claimed', expected: 'claimed' }]);
  });

  it('the port difference is pinned for WebKit on Linux alone: not on macOS, not on Windows, not for another engine', () => {
    expect(portUnclaimed('webkit', 'linux')).toEqual(['nso', 'st', 'tn']);
    expect([portUnclaimed('webkit', 'darwin'), portUnclaimed('webkit', 'win32')]).toEqual([[], []]);
    expect([portUnclaimed('chromium', 'linux'), portUnclaimed('gecko', 'linux')]).toEqual([[], []]);
  });

  it('a loaded set held to another language’s FormatJS output fails, naming language and case', () => {
    const { plan } = correctnessPlan('node', ['ht']);
    const date = plan.languages[0]?.date;
    if (typeof date !== 'object') throw new Error(`ht's date is not loaded in Node: ${JSON.stringify(date)}`);
    const wrong = { ...plan, languages: plan.languages.map((l) => ({ ...l, date: { ...date, expected: 'January 15, 2026' } })) };
    expect(runCorrectness(wrong).filter((r) => r.actual !== r.expected).map((r) => r.name)).toEqual([`ht date (${date.locale}, FormatJS)`]);
  });

  it('the he list expected as CLDR’s pattern is written on the FormatJS path fails', () => {
    const { plan } = correctnessPlan('chromium', ['he']);
    expect(plan.languages[0]?.list?.expected).toBe('A ו-B');
    const wrong = { ...plan, languages: plan.languages.map((l) => ({ ...l, list: { locale: 'he', expected: 'A וB' } })) };
    expect(runCorrectness(wrong).filter((r) => r.actual !== r.expected).map((r) => r.name)).toEqual(['he list (he, FormatJS)']);
  });
});
