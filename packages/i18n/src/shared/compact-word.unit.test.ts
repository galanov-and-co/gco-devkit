import { NumberFormat } from '@formatjs/intl-numberformat';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { readFormatData } from '../build/format-data.js';
import { holdsCompactWord, installCompactWord, printingWordAlone } from './compact-word.js';
import { I18nError } from './errors.js';
import { formatCurrency, formatNumber, getNumberFormat } from './format/number.js';
import { registerFormatData } from './format-data.js';
import type { FormatJsClass } from './format-data.js';
import { toLocaleTag } from './locale.js';

type Plurals = Record<string, Record<string, string>>;
interface Entry {
  locale: string;
  data: { numbers: Record<'decimal', Record<string, { short: Plurals; long?: Plurals }>> };
}

/** A stand-in with the shape the wrapper reads: a static `__addLocaleData` storing into `localeData`. */
function stubClass(held: Record<string, unknown> = {}) {
  return class {
    static localeData: Record<string, unknown> = held;
    static __addLocaleData(...data: { data: unknown; locale: string }[]): void {
      for (const { data: d, locale } of data) this.localeData[locale] = d;
    }
  };
}

/**
 * English's number data with three patterns that have no digit placeholder, none of them CLDR's: a short million,
 * a long billion and a short trillion. FormatJS 10 holds no compact currency table: currency prints the decimal one.
 */
function synthetic(): Entry {
  const [entry] = structuredClone(readFormatData('en', ['number']).number) as unknown as [Entry];
  const { decimal } = entry.data.numbers;
  (decimal['latn']!.short['1000000']!)['one'] = 'mega';
  (decimal['latn']!.long!['1000000000']!)['one'] = 'a billion';
  (decimal['latn']!.short['1000000000000']!)['one'] = 'grand';
  return entry;
}

const Class = NumberFormat as unknown as typeof Intl.NumberFormat & { __addLocaleData(...data: unknown[]): void };
const MARK = '⁠';
type Ranged = Intl.NumberFormat & {
  formatRange(start: number, end: number): string;
  formatRangeToParts(start: number, end: number): { type: string; value: string; source: string }[];
};
const format = (options: Intl.NumberFormatOptions) => printingWordAlone(new Class('en', options)) as Ranged;

describe('installCompactWord', () => {
  it('holds no mended pattern for a class whose data has a placeholder in every compact pattern', () => {
    const Stub = stubClass({ en: readFormatData('en', ['number']).number?.[0] });
    const before = JSON.stringify(Stub.localeData);
    installCompactWord(Stub);
    expect(JSON.stringify(Stub.localeData)).toBe(before);
    expect(holdsCompactWord(Stub)).toBe(false);
  });

  it('gives a pattern without a digit placeholder one, and a mark, in data the class already holds', () => {
    const Stub = stubClass({ en: synthetic().data });
    installCompactWord(Stub);
    const { decimal } = (Stub.localeData['en'] as Entry['data']).numbers;
    expect(decimal['latn']?.short['1000000']).toEqual({ one: `0 ${MARK}mega`, other: '0M' });
    expect(decimal['latn']?.long?.['1000000000']).toEqual({ one: `0 ${MARK}a billion`, other: '0 billion' });
    expect(decimal['latn']?.short['1000000000000']).toEqual({ one: `0 ${MARK}grand`, other: '0T' });
    expect(holdsCompactWord(Stub)).toBe(true);
  });

  it('wraps a class once', () => {
    const Stub = stubClass();
    installCompactWord(Stub);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
    const wrapped = Stub.__addLocaleData;
    installCompactWord(Stub);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
    expect(Stub.__addLocaleData).toBe(wrapped);
  });

  it('throws, naming the package version, for a class whose shape changed', () => {
    expect(() => installCompactWord({ localeData: {} })).toThrow(I18nError);
    expect(() => installCompactWord({ __addLocaleData: () => undefined })).toThrow(
      '@formatjs/intl-numberformat: the class lacks a function __addLocaleData or an object localeData; the compact-word mend was written against 9.4.3',
    );
  });
});

describe('a pattern without a digit placeholder, in FormatJS’s NumberFormat', () => {
  it('is mended in data added after the wrap, at any magnitude, short or long', () => {
    installCompactWord(Class);
    expect(holdsCompactWord(Class)).toBe(false);
    Class.__addLocaleData(synthetic());
    expect(holdsCompactWord(Class)).toBe(true);
  });

  it('prints with the number before it from the class itself', () => {
    expect(new Class('en', { notation: 'compact' }).format(1e6)).toBe(`1 ${MARK}mega`);
    expect(new Class('en', { notation: 'compact', compactDisplay: 'long' }).format(1e9)).toBe(`1 ${MARK}a billion`);
  });

  it('prints alone, with the sign, unit and currency around it', () => {
    expect(format({ notation: 'compact' }).format(1e6)).toBe('mega');
    expect(format({ notation: 'compact' }).format(-1e6)).toBe('-mega');
    expect(format({ notation: 'compact', signDisplay: 'always' }).format(1e6)).toBe('+mega');
    expect(format({ notation: 'compact', style: 'unit', unit: 'kilometer' }).format(1e6)).toBe('mega km');
    expect(format({ notation: 'compact', compactDisplay: 'long' }).format(1e9)).toBe('a billion');
    expect(format({ notation: 'compact', compactDisplay: 'long', style: 'currency', currency: 'USD', currencyDisplay: 'name' }).format(1e9)).toBe(
      'a billion US dollars',
    );
    expect(format({ notation: 'compact', style: 'currency', currency: 'USD' }).format(1e12)).toBe('$grand');
  });

  it('leaves a pattern with a placeholder as FormatJS prints it', () => {
    expect(format({ notation: 'compact' }).format(2e6)).toBe('2M');
    expect(format({ notation: 'compact' }).format(1000)).toBe('1K');
    expect(format({ notation: 'compact', compactDisplay: 'long' }).format(2e9)).toBe('2 billion');
    expect(format({ notation: 'compact', minimumFractionDigits: 2 }).format(1e6)).toBe('1.00M');
  });

  it('prints alone in parts and in ranges, the mark in none', () => {
    const compact = format({ notation: 'compact' });
    expect(compact.formatToParts(-1e6)).toEqual([
      { type: 'minusSign', value: '-' },
      { type: 'compact', value: 'mega' },
    ]);
    expect(compact.formatRange(1e6, 2e6)).toBe('mega – 2M');
    expect(compact.formatRange(1000, 1e6)).toBe('1K – mega');
    expect(compact.formatRangeToParts(1e6, 2e6).map(({ type, value, source }) => `${source} ${type} ${value}`)).toEqual([
      'startRange compact mega',
      'shared literal  – ',
      'endRange integer 2',
      'endRange compact M',
    ]);
  });

  it('stays the formatter it was given: the same instance of the class, with its resolved options', () => {
    const given = new Class('en', { notation: 'compact', maximumFractionDigits: 1 });
    const options = given.resolvedOptions();
    const returned = printingWordAlone(given);
    expect(returned).toBe(given);
    expect(returned).toBeInstanceOf(Class);
    expect(Object.getPrototypeOf(returned)).toBe(Class.prototype);
    expect(returned.resolvedOptions()).toEqual(options);
    expect(returned.formatToParts(2e6)).toEqual(new Class('en', { notation: 'compact', maximumFractionDigits: 1 }).formatToParts(2e6));
  });
});

describe('one payload registered with two copies of FormatJS’s class', () => {
  it('prints no mark from the package’s formatters through either copy', async () => {
    const second = pathToFileURL(createRequire(import.meta.url).resolve('@formatjs/intl-numberformat')).href;
    const { NumberFormat: Copy } = (await import(/* @vite-ignore */ `${second}?copy`)) as { NumberFormat: FormatJsClass };
    expect(Copy).not.toBe(NumberFormat);
    const data = readFormatData('it', ['number']);
    const long = { notation: 'compact', compactDisplay: 'long' } as const;
    for (const number of [NumberFormat as unknown as FormatJsClass, Copy]) {
      registerFormatData('it', data, { number });
      const format = getNumberFormat(toLocaleTag('it'), long) as Ranged;
      expect(format).toBeInstanceOf(number);
      expect([
        formatNumber(1000, toLocaleTag('it'), long),
        formatCurrency({ amount: -100000, currency: 'EUR' }, toLocaleTag('it'), { ...long, currencyDisplay: 'name' }),
        format.formatToParts(1000).map(({ type, value }) => `${type} ${value}`).join('|'),
        format.formatRange(1000, 2000),
        format.formatRangeToParts(1000, 2000).map(({ value }) => value).join(''),
      ]).toEqual(['mille', '-mille euro', 'compact mille', 'mille - 2 mila', 'mille - 2 mila']);
    }
  });
});
