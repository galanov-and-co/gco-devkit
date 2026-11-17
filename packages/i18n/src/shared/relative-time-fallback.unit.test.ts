import { describe, expect, it } from 'vitest';

import { I18nError } from './errors.js';
import { installRelativeTimeFallback } from './relative-time-fallback.js';

/** A stand-in with the shape the wrapper reads: a static `__addLocaleData` storing into `localeData`. */
function stubClass(held: Record<string, unknown> = {}) {
  return class {
    static localeData: Record<string, unknown> = held;
    static __addLocaleData(...data: { data: unknown; locale: string }[]): void {
      for (const { data: d, locale } of data) this.localeData[locale] = d;
    }
  };
}

const only = (other: string) => ({ future: { other }, past: { other: `-${other}` } });

describe('installRelativeTimeFallback', () => {
  it('fills every missing category from other, on the future and the past side, for data added after the wrap', () => {
    const Class = stubClass();
    installRelativeTimeFallback(Class);
    Class.__addLocaleData({ locale: 'myv', data: { day: only('+{0} d'), nu: ['latn'] } });
    expect(Class.localeData['myv']).toEqual({
      day: {
        future: { other: '+{0} d', zero: '+{0} d', one: '+{0} d', two: '+{0} d', few: '+{0} d', many: '+{0} d' },
        past: { other: '-+{0} d', zero: '-+{0} d', one: '-+{0} d', two: '-+{0} d', few: '-+{0} d', many: '-+{0} d' },
      },
      nu: ['latn'],
    });
  });

  it('keeps the categories an entry has', () => {
    const Class = stubClass();
    installRelativeTimeFallback(Class);
    Class.__addLocaleData({ locale: 'ru', data: { day: { future: { one: 'через {0} день', other: 'через {0} дня' } } } });
    expect((Class.localeData['ru'] as { day: { future: Record<string, string> } }).day.future['one']).toBe('через {0} день');
  });

  it('fills the entries the class already holds when it is wrapped (React Native’s replayed buffer)', () => {
    const Class = stubClass({ tg: { day: only('пас аз {0} рӯз') } });
    installRelativeTimeFallback(Class);
    expect((Class.localeData['tg'] as { day: { future: Record<string, string> } }).day.future['one']).toBe('пас аз {0} рӯз');
  });

  it('wraps a class once', () => {
    const Class = stubClass();
    installRelativeTimeFallback(Class);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
    const wrapped = Class.__addLocaleData;
    installRelativeTimeFallback(Class);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
    expect(Class.__addLocaleData).toBe(wrapped);
  });

  it('throws, naming the package version, for a class without a function __addLocaleData', () => {
    const noAdd = { localeData: {} };
    expect(() => installRelativeTimeFallback(noAdd)).toThrow(I18nError);
    expect(() => installRelativeTimeFallback(noAdd)).toThrow(
      '@formatjs/intl-relativetimeformat: the class lacks a function __addLocaleData; the relative-time fallback was written against 12.3.15',
    );
  });

  it('throws, naming the package version, for a class without an object localeData', () => {
    const noData = { __addLocaleData: () => undefined };
    expect(() => installRelativeTimeFallback(noData)).toThrow(
      '@formatjs/intl-relativetimeformat: the class lacks an object localeData; the relative-time fallback was written against 12.3.15',
    );
  });
});
