import { describe, expect, it } from 'vitest';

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

describe('installPluralRulesLookup', () => {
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
