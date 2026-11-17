import { describe, expect, it } from 'vitest';

import { installCurrencyNameFallback } from './currency-name-fallback.js';
import { I18nError } from './errors.js';

/** A stand-in with the shape the wrapper reads: a static `__addLocaleData` storing into `localeData`. */
function stubClass(held: Record<string, unknown> = {}) {
  return class {
    static localeData: Record<string, unknown> = held;
    static __addLocaleData(...data: { data: unknown; locale: string }[]): void {
      for (const { data: d, locale } of data) this.localeData[locale] = d;
    }
  };
}

const haw = () => ({ currencies: { USD: { displayName: {}, symbol: '$' }, EUR: { displayName: { other: 'eulo' }, symbol: '€' } } });

describe('installCurrencyNameFallback', () => {
  it('names a currency without a name by its code, and keeps a name the data has, for data added after the wrap', () => {
    const Class = stubClass();
    installCurrencyNameFallback(Class);
    Class.__addLocaleData({ locale: 'haw', data: haw() });
    expect(Class.localeData['haw']).toEqual({
      currencies: { USD: { displayName: { other: 'USD' }, symbol: '$' }, EUR: { displayName: { other: 'eulo' }, symbol: '€' } },
    });
  });

  it('fills the entries the class already holds when it is wrapped', () => {
    const Class = stubClass({ haw: haw() });
    installCurrencyNameFallback(Class);
    expect((Class.localeData['haw'] as ReturnType<typeof haw>).currencies.USD.displayName).toEqual({ other: 'USD' });
  });

  it('passes data without currencies through', () => {
    const Class = stubClass();
    installCurrencyNameFallback(Class);
    Class.__addLocaleData({ locale: 'xx', data: { nu: ['latn'] } });
    expect(Class.localeData['xx']).toEqual({ nu: ['latn'] });
  });

  it('wraps a class once', () => {
    const Class = stubClass();
    installCurrencyNameFallback(Class);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
    const wrapped = Class.__addLocaleData;
    installCurrencyNameFallback(Class);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
    expect(Class.__addLocaleData).toBe(wrapped);
  });

  it('throws, naming the package version, for a class whose shape changed', () => {
    expect(() => installCurrencyNameFallback({ localeData: {} })).toThrow(I18nError);
    expect(() => installCurrencyNameFallback({ localeData: {} })).toThrow(
      '@formatjs/intl-numberformat: the class lacks a function __addLocaleData; the currency-name fallback was written against 9.4.3',
    );
    expect(() => installCurrencyNameFallback({ __addLocaleData: () => undefined })).toThrow('the class lacks an object localeData');
  });
});
