import { describe, expect, it, vi } from 'vitest';

import { I18nError } from './errors.js';
import { installPluralRulesLookup, minimizedFirst, withLookup } from './plural-rules-lookup.js';

/** A stand-in for FormatJS's class: a static `__addLocaleData`, and each construction's arguments recorded. */
function stubClass() {
  const calls: unknown[][] = [];
  const Class = class {
    static __addLocaleData(): void {}
    constructor(...args: unknown[]) {
      calls.push(args);
    }
  };
  return { holder: { PluralRules: Class as unknown as typeof Intl.PluralRules }, calls };
}

describe('withLookup', () => {
  it('sets lookup when options are absent or set no matcher, inheriting every other option', () => {
    expect(withLookup(undefined)).toEqual({ localeMatcher: 'lookup' });
    const options = withLookup({ type: 'ordinal' }) as Intl.PluralRulesOptions;
    expect([options.localeMatcher, options.type]).toEqual(['lookup', 'ordinal']);
  });

  it('keeps an explicit matcher, and null, as given', () => {
    const bestFit = { localeMatcher: 'best fit' };
    expect(withLookup(bestFit)).toBe(bestFit);
    expect(withLookup(null)).toBeNull();
  });
});

describe('minimizedFirst', () => {
  it('puts each tag’s minimized form before it', () => {
    expect(minimizedFirst('pt-Latn-PT')).toEqual(['pt-PT', 'pt-Latn-PT']);
    expect(minimizedFirst(['uz-Cyrl', 'en-Latn-US'])).toEqual(['uz-Cyrl', 'uz-Cyrl', 'en', 'en-Latn-US']);
    expect(minimizedFirst(new Intl.Locale('sr-Latn-RS'))).toEqual(['sr-Latn', new Intl.Locale('sr-Latn-RS')]);
  });

  it('keeps undefined, and a tag Intl.Locale refuses, as given', () => {
    expect(minimizedFirst(undefined)).toBeUndefined();
    expect(minimizedFirst(['x'])).toEqual(['x']);
  });

  it('skips a sparse array’s holes, as FormatJS does, and keeps an element Intl.Locale refuses', () => {
    expect(minimizedFirst([, 'pt-Latn-PT'])).toEqual(['pt-PT', 'pt-Latn-PT']);
    expect(minimizedFirst(['uz', 5])).toEqual(['uz', 'uz', 5]);
  });

  it('passes any value other than a string, an Intl.Locale or an array through untouched', () => {
    const arrayLike = { length: 1, 0: 'pt-Latn-PT' };
    for (const value of [arrayLike, 5, null, true, Symbol.for('x')]) expect(minimizedFirst(value)).toBe(value);
  });
});

/**
 * A stand-in with FormatJS's registry and selection: `localeData` filled by `__addLocaleData`, and `select` and
 * `selectRange` calling uz's rule, for each finite count, with the strings FormatJS 6.3.15 composes (`1.0.5` by
 * default), rules recording the operand and exponent they read. `resolvedOptions` reports `en`, Node's data, unless
 * `resolved` names another locale, and counts its calls.
 */
function dataClass(options: Record<string, unknown>, composed: string[] = ['1.0.5', '1.0.5']) {
  const operands: unknown[] = [];
  const resolved = { locale: 'en', ...options };
  const calls = { resolvedOptions: 0 };
  const rules = (): { fn: (operand: unknown, isOrdinal?: boolean, exponent?: number) => string } => ({
    fn: (operand, _isOrdinal, exponent = 0) => (operands.push(exponent === 0 ? operand : [operand, exponent]), 'other'),
  });
  const Class = class {
    static localeData: Record<string, { fn: (operand: unknown, isOrdinal?: boolean, exponent?: number) => string }> = { uz: rules() };
    static __addLocaleData(...data: { locale: string }[]): void {
      for (const { locale } of data) Class.localeData[locale] = rules();
    }
    resolvedOptions(): Record<string, unknown> {
      calls.resolvedOptions += 1;
      return resolved;
    }
    select(value: number): string {
      return Number.isFinite(Number(value)) ? Class.localeData['uz']!.fn(composed[0]) : 'other';
    }
    selectRange(start: number, end: number): string {
      if (Number.isFinite(Number(start))) Class.localeData['uz']!.fn(composed[0]);
      return Number.isFinite(Number(end)) ? Class.localeData['uz']!.fn(composed[1]) : 'other';
    }
  };
  return { holder: { PluralRules: Class as unknown as typeof Intl.PluralRules }, Class, operands, resolved, calls };
}

describe('installPluralRulesLookup', () => {
  it('hands rules registered before and after it the formatted operand, trailing zeros kept, wrapping each once', () => {
    const { holder, Class, operands } = dataClass({ minimumFractionDigits: 2, maximumFractionDigits: 3 }, ['1.0.5', '2.0']);
    installPluralRulesLookup(holder);
    const Installed = holder.PluralRules as unknown as typeof Class;
    Installed.__addLocaleData({ locale: 'da' });
    const uz = Class.localeData['uz']!.fn;
    Installed.__addLocaleData({ locale: 'cy' });
    expect(Class.localeData['uz']!.fn).toBe(uz);
    const rules = new holder.PluralRules('uz') as Intl.PluralRules & { selectRange(start: number, end: number): string };
    rules.select(1.1);
    rules.select(-0.5);
    rules.selectRange(1.5, 2);
    for (const locale of ['da', 'cy']) Class.localeData[locale]!.fn('1.0.5');
    // Outside select, a rule reads FormatJS's string, as before.
    expect(operands).toEqual(['1.10', '0.50', '1.50', '2.00', '1.0.5', '1.0.5']);
  });

  it('formats a numeric string as FormatJS converts it', () => {
    const { holder, operands } = dataClass({ minimumFractionDigits: 2, maximumFractionDigits: 3 });
    installPluralRulesLookup(holder);
    new holder.PluralRules('uz').select('1.5' as unknown as number);
    expect(operands).toEqual(['1.50']);
  });

  it('formats by significant digits when the rules do', () => {
    const { holder, operands } = dataClass({ minimumSignificantDigits: 3, maximumSignificantDigits: 3, roundingPriority: 'auto' });
    installPluralRulesLookup(holder);
    new holder.PluralRules('uz').select(1.5);
    expect(operands).toEqual(['1.50']);
  });

  it('passes a string without a point unformatted in standard notation, and none pending for a non-finite count', () => {
    const { holder, operands, calls } = dataClass({ minimumFractionDigits: 1, maximumFractionDigits: 1 }, ['7', '2.0.4']);
    installPluralRulesLookup(holder);
    const formatToParts = vi.spyOn(Intl.NumberFormat.prototype, 'formatToParts');
    try {
      new holder.PluralRules('uz').select(7);
      expect(formatToParts).not.toHaveBeenCalled();
      // No formatter was built: building one reads the resolved options.
      expect(calls.resolvedOptions).toBe(0);
    } finally {
      formatToParts.mockRestore();
    }
    // FormatJS calls the rule for the end alone: its operand is 2's, never Infinity's.
    (new holder.PluralRules('uz') as Intl.PluralRules & { selectRange(start: number, end: number): string }).selectRange(Infinity, 2.4);
    expect(operands).toEqual(['7', '2.4']);
  });

  it('writes a scientific or compact mantissa out in full beside its exponent', () => {
    const scientific = dataClass({ notation: 'scientific', minimumFractionDigits: 0, maximumFractionDigits: 3 }, ['0.002', '1500000']);
    installPluralRulesLookup(scientific.holder);
    (new scientific.holder.PluralRules('uz', { notation: 'scientific' } as Intl.PluralRulesOptions) as Intl.PluralRules & { selectRange(start: number, end: number): string }).selectRange(0.0015, 1_500_000);
    // FormatJS's compact rounding, as its resolvedOptions reports it.
    const compactDigits = { minimumFractionDigits: 0, maximumFractionDigits: 0, minimumSignificantDigits: 1, maximumSignificantDigits: 2 };
    const compact = dataClass({ notation: 'compact', ...compactDigits, roundingPriority: 'morePrecision' }, ['1001', '1234561']);
    installPluralRulesLookup(compact.holder);
    (new compact.holder.PluralRules('uz', { notation: 'compact' } as Intl.PluralRulesOptions) as Intl.PluralRules & { selectRange(start: number, end: number): string }).selectRange(1000.5, 1_234_561);
    expect([...scientific.operands, ...compact.operands]).toEqual([
      ['0.0015', -3],
      ['1500000', 6],
      ['1000', 3],
      ['1200000', 6],
    ]);
  });

  it('leaves the rule FormatJS’s string while its locale’s number data is not loaded, and tries again', () => {
    // A locale Node has no data for stands in for number data not yet imported.
    const { holder, operands, resolved } = dataClass({ locale: 'qaa', minimumFractionDigits: 2, maximumFractionDigits: 3 });
    installPluralRulesLookup(holder);
    const rules = new holder.PluralRules('qaa');
    rules.select(1.5);
    resolved.locale = 'en';
    rules.select(1.5);
    expect(operands).toEqual(['1.0.5', '1.50']);
  });

  it('leaves the rule FormatJS’s string when the formatter cannot be built', () => {
    // Options NumberFormat refuses (a minimum above the maximum).
    const { holder, operands } = dataClass({ minimumFractionDigits: 3, maximumFractionDigits: 1 });
    installPluralRulesLookup(holder);
    expect(new holder.PluralRules('uz').select(1.5)).toBe('other');
    expect(operands).toEqual(['1.0.5']);
  });

  it('constructs the FormatJS class with lookup and minimized-first tags by default', () => {
    const { holder, calls } = stubClass();
    installPluralRulesLookup(holder);
    new holder.PluralRules('pt-Latn-PT', { type: 'ordinal' });
    const [locales, options] = calls[0] as [unknown, Intl.PluralRulesOptions];
    expect(locales).toEqual(['pt-PT', 'pt-Latn-PT']);
    expect([options.localeMatcher, options.type]).toEqual(['lookup', 'ordinal']);
    expect([holder.PluralRules.name, holder.PluralRules.length]).toEqual(['PluralRules', 0]);
  });

  it('passes an explicit best fit through untouched', () => {
    const { holder, calls } = stubClass();
    installPluralRulesLookup(holder);
    new holder.PluralRules('uz-Cyrl', { localeMatcher: 'best fit' });
    expect(calls[0]).toEqual(['uz-Cyrl', { localeMatcher: 'best fit' }]);
  });

  it('registers CLDR root’s rules as the default locale, over a default data registered earlier had set', () => {
    const { holder, Class } = dataClass({});
    Object.assign(Class, { __defaultLocale: 'uz' });
    installPluralRulesLookup(holder);
    expect(Object.keys(Class.localeData)).toEqual(['uz', 'und']);
    expect((Class as unknown as { __defaultLocale: string }).__defaultLocale).toBe('und');
  });

  it('selects other for every count, cardinal and ordinal, by the root rules it registers with FormatJS’s class', async () => {
    // FormatJS's own class, in a module instance of this test's: the stub above keeps no rule it is handed.
    const { PluralRules } = await import('@formatjs/intl-pluralrules');
    const holder = { PluralRules: PluralRules as unknown as typeof Intl.PluralRules };
    installPluralRulesLookup(holder);
    for (const tag of ['und', 'ba']) {
      for (const type of ['cardinal', 'ordinal'] as const) {
        const rules = new holder.PluralRules(tag, { type });
        expect(rules.resolvedOptions().locale).toBe('und');
        expect(rules.resolvedOptions().pluralCategories).toEqual(['other']);
        expect([0, 1, 2, 1.5, 21].map((count) => rules.select(count))).toEqual(['other', 'other', 'other', 'other', 'other']);
      }
    }
  });

  it('installs once', () => {
    const { holder } = stubClass();
    installPluralRulesLookup(holder);
    const first = holder.PluralRules;
    installPluralRulesLookup(holder);
    expect(holder.PluralRules).toBe(first);
  });

  it('refuses a class that is not FormatJS’s', () => {
    expect(() => installPluralRulesLookup({ PluralRules: Intl.PluralRules })).toThrow(I18nError);
  });
});
