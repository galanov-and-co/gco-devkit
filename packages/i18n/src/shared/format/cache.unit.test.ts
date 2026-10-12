import { describe, expect, it } from 'vitest';

import { clearFormatterCaches, memoizeFormatter } from './cache.js';

interface FakeFormatter {
  readonly id: number;
}

/** A memoized constructor that counts how often it actually ran. */
function countingMemo(): {
  get: (locale: string, options?: { n: number }) => FakeFormatter;
  constructed: () => number;
} {
  let constructed = 0;
  const get = memoizeFormatter<FakeFormatter, { n: number }>(() => {
    constructed += 1;
    return { id: constructed };
  });
  return { get, constructed: () => constructed };
}

describe('memoizeFormatter', () => {
  it('constructs once per (locale, options) pair', () => {
    const { get, constructed } = countingMemo();

    const first = get('en', { n: 1 });

    expect(get('en', { n: 1 })).toBe(first);
    expect(constructed()).toBe(1);
  });

  it('keys on the locale', () => {
    const { get, constructed } = countingMemo();

    expect(get('de', { n: 1 })).not.toBe(get('en', { n: 1 }));
    expect(constructed()).toBe(2);
  });

  it('keys on the options', () => {
    const { get, constructed } = countingMemo();

    expect(get('en', { n: 1 })).not.toBe(get('en', { n: 2 }));
    expect(constructed()).toBe(2);
  });

  it('treats an absent options object as its own key', () => {
    const { get } = countingMemo();

    expect(get('en')).toBe(get('en'));
    expect(get('en')).not.toBe(get('en', { n: 1 }));
  });

  it('drops the cache rather than growing without bound', () => {
    const { get } = countingMemo();
    const first = get('en', { n: 0 });

    // The `get*` wrappers are exported, so an options object built from data
    // could otherwise pin one entry per distinct value for the process's life.
    for (let n = 1; n <= 300; n += 1) {
      get('en', { n });
    }

    expect(get('en', { n: 0 })).not.toBe(first);
  });

  it('does not drop the cache below the cap', () => {
    const { get } = countingMemo();
    const first = get('en', { n: 0 });

    for (let n = 1; n < 200; n += 1) {
      get('en', { n });
    }

    expect(get('en', { n: 0 })).toBe(first);
  });

  it('drops every cache when format data is registered', () => {
    const { get, constructed } = countingMemo();
    const first = get('hy');

    clearFormatterCaches();

    expect(get('hy')).not.toBe(first);
    expect(constructed()).toBe(2);
  });

  it('drops only the formatters whose locale the registration names, with or without options', () => {
    const { get } = countingMemo();
    const [hy, hyWithOptions, de] = [get('hy'), get('hy', { n: 1 }), get('de', { n: 1 })];
    const asked: string[] = [];

    clearFormatterCaches((locale) => {
      asked.push(locale);
      return locale === 'hy';
    });

    expect(get('de', { n: 1 })).toBe(de);
    expect(get('hy')).not.toBe(hy);
    expect(get('hy', { n: 1 })).not.toBe(hyWithOptions);
    // Each locale is asked once, whatever its number of keys.
    expect(asked.filter((locale) => locale === 'hy')).toHaveLength(1);
  });
});
