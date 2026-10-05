import { describe, expect, it } from 'vitest';

import { I18nError } from './errors.js';
import { installPluralRulesLookup, minimizedFirst, repairOperand, withLookup } from './plural-rules-lookup.js';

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

/** A stand-in with FormatJS's registry: `localeData` keyed by locale, filled by `__addLocaleData`, rules recording operands. */
function dataClass() {
  const operands: unknown[] = [];
  const rules = (): { fn: (operand: unknown) => string } => ({ fn: (operand) => (operands.push(operand), 'other') });
  const Class = class {
    static localeData: Record<string, { fn: (operand: unknown) => string }> = { uz: rules() };
    static __addLocaleData(...data: { locale: string }[]): void {
      for (const { locale } of data) Class.localeData[locale] = rules();
    }
  };
  return { holder: { PluralRules: Class as unknown as typeof Intl.PluralRules }, Class, operands };
}

describe('repairOperand', () => {
  it('undoes FormatJS’s `I.0.F` composition, the exponent form String gives a fraction below 1e-6 included', () => {
    const composed = ['1.0.5', '0.0.25', '21.0.05', '1000000.0.5', '0.1e-7', '0.1.5e-7', '1.2.25e-8'];
    expect(composed.map(repairOperand)).toEqual(['1.5', '0.25', '21.05', '1000000.5', '0.0000001', '0.00000015', '1.0000000225']);
  });

  it('keeps an integer, a zero fraction, a well-formed operand and a non-string as given', () => {
    for (const operand of ['1', '1.0', '1.5', '0.05', '1e+21', 1.5, undefined]) expect(repairOperand(operand)).toBe(operand);
  });
});

describe('installPluralRulesLookup', () => {
  it('repairs the operand for rules registered before and after it, wrapping each once', () => {
    const { holder, Class, operands } = dataClass();
    installPluralRulesLookup(holder);
    (holder.PluralRules as unknown as typeof Class).__addLocaleData({ locale: 'da' });
    const uz = Class.localeData['uz']!.fn;
    (holder.PluralRules as unknown as typeof Class).__addLocaleData({ locale: 'cy' });
    expect(Class.localeData['uz']!.fn).toBe(uz);
    for (const locale of ['uz', 'da', 'cy']) Class.localeData[locale]!.fn('1.0.5');
    expect(operands).toEqual(['1.5', '1.5', '1.5']);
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
