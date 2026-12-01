import { NumberFormat } from '@formatjs/intl-numberformat';
import { afterEach, describe, expect, it } from 'vitest';

import { readFormatData } from '../../build/format-data.js';
import { dropFormatData, registerFormatData } from '../format-data.js';
import type { FormatJsClass } from '../format-data.js';
import { toLocaleTag } from '../locale.js';
import { formatCurrency, getNumberFormat } from './number.js';

const FormatJs = NumberFormat as unknown as FormatJsClass;
const LONG = { notation: 'compact', compactDisplay: 'long', style: 'currency', currency: 'USD' } as const;
const SHORT = { ...LONG, compactDisplay: 'short' } as const;

/** An engine-like class: no static `localeData`, recording the options each formatter is built with. */
class Recording extends Intl.NumberFormat {
  static readonly seen: (Intl.NumberFormatOptions | undefined)[] = [];
  static __addLocaleData(): void {
    // Registers nothing: the class formats with the engine's own data.
  }
  constructor(locale: string, options?: Intl.NumberFormatOptions) {
    super(locale, options);
    Recording.seen.push(options);
  }
}

afterEach(() => {
  for (const tag of ['it', 'ss']) dropFormatData(tag);
});

describe('compact long currency on FormatJS’s NumberFormat', () => {
  it('prints the short pattern, as ICU prints it', () => {
    registerFormatData('it', readFormatData('it', ['number']), { number: FormatJs });
    registerFormatData('ss', readFormatData('ss', ['number']), { number: FormatJs });
    expect(getNumberFormat(toLocaleTag('it'), LONG)).toBeInstanceOf(NumberFormat);
    expect(getNumberFormat(toLocaleTag('it'), LONG).format(1000)).toBe('1K\u00a0USD');
    expect(getNumberFormat(toLocaleTag('ss'), LONG).format(1000)).toBe('US$1K');
    expect(formatCurrency({ amount: 150_000_000, currency: 'USD' }, toLocaleTag('ss'), { notation: 'compact', compactDisplay: 'long' })).toBe(
      'US$1,5M',
    );
  });

  it('reports the caller’s long in resolvedOptions, and the class’s short for a short formatter built after it', () => {
    registerFormatData('it', readFormatData('it', ['number']), { number: FormatJs });
    const long = getNumberFormat(toLocaleTag('it'), LONG);
    expect(long.resolvedOptions().compactDisplay).toBe('long');
    const short = getNumberFormat(toLocaleTag('it'), SHORT);
    expect(short).not.toBe(long);
    expect(short.resolvedOptions().compactDisplay).toBe('short');
    expect(getNumberFormat(toLocaleTag('it'), LONG).resolvedOptions().compactDisplay).toBe('long');
  });

  it('prints the short pattern for a narrow symbol and for the code, outside Tier 0 too, as ICU prints them', () => {
    registerFormatData('ss', readFormatData('ss', ['number']), { number: FormatJs });
    const printed = (currencyDisplay: 'narrowSymbol' | 'code'): string =>
      getNumberFormat(toLocaleTag('ss'), { ...LONG, currencyDisplay }).format(1000);
    expect(printed('narrowSymbol')).toBe('$1K');
    expect(printed('code')).toBe('USD 1K');
  });

  it('keeps the long name pattern when the currency prints as its name', () => {
    registerFormatData('it', readFormatData('it', ['number']), { number: FormatJs });
    expect(getNumberFormat(toLocaleTag('it'), { ...LONG, currencyDisplay: 'name' }).format(1000)).toBe('mille dollari statunitensi');
  });
});

describe('compact long currency on a class without localeData', () => {
  it('builds the formatter with the caller’s options', () => {
    registerFormatData('it', readFormatData('it', ['number']), { number: Recording });
    Recording.seen.length = 0;
    const format = getNumberFormat(toLocaleTag('it'), LONG);
    expect(format).toBeInstanceOf(Recording);
    expect(Recording.seen).toEqual([LONG]);
  });
});
