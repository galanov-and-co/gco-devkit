import { describe, expect, it } from 'vitest';

import { InvalidMoneyAmountError } from '../errors.js';
import { toLocaleTag } from '../locale.js';
import { createComparator, getCollator } from './collator.js';
import { formatDate, formatDateToParts, getDateTimeFormat } from './date.js';
import { formatList, getListFormat } from './list.js';
import { formatCurrency, formatNumber, getNumberFormat } from './number.js';
import { formatRelativeTime, getRelativeTimeFormat } from './relative-time.js';

const EN_US = toLocaleTag('en-US');
const DE_DE = toLocaleTag('de-DE');
const INSTANT = new Date(Date.UTC(2026, 6, 31, 15, 30));

describe('formatDate', () => {
  it('formats an instant in the locale it is given', () => {
    expect(formatDate(INSTANT, EN_US, { timeZone: 'UTC', dateStyle: 'long' })).toBe('July 31, 2026');
  });

  it('formats the same instant differently in another locale', () => {
    expect(formatDate(INSTANT, DE_DE, { timeZone: 'UTC', dateStyle: 'long' })).toBe('31. Juli 2026');
  });

  it('accepts epoch milliseconds as well as a Date', () => {
    expect(formatDate(INSTANT.getTime(), EN_US, { timeZone: 'UTC', dateStyle: 'long' })).toBe(
      'July 31, 2026',
    );
  });

  it('exposes the formatted parts', () => {
    const parts = formatDateToParts(INSTANT, EN_US, { timeZone: 'UTC', dateStyle: 'long' });

    expect(parts.find((part) => part.type === 'month')?.value).toBe('July');
    expect(parts.find((part) => part.type === 'year')?.value).toBe('2026');
  });
});

describe('formatNumber', () => {
  it('uses the locale group and decimal separators', () => {
    expect(formatNumber(1234.5, EN_US)).toBe('1,234.5');
    expect(formatNumber(1234.5, DE_DE)).toBe('1.234,5');
  });
});

describe('formatCurrency', () => {
  it('converts minor units to major units for a 2-digit currency', () => {
    expect(formatCurrency({ amount: 1999, currency: 'USD' }, EN_US)).toBe('$19.99');
  });

  it('leaves a 0-digit currency alone', () => {
    expect(formatCurrency({ amount: 1999, currency: 'JPY' }, EN_US)).toBe('¥1,999');
  });

  it('shifts a 3-digit currency by three places', () => {
    // ICU separates a currency code from the amount with U+00A0, not a space.
    expect(formatCurrency({ amount: 1999, currency: 'KWD' }, EN_US)).toBe('KWD\u00A01.999');
  });

  it('does not let caller options corrupt the minor-unit exponent', () => {
    expect(formatCurrency({ amount: 1999, currency: 'JPY' }, EN_US, { maximumFractionDigits: 2 })).toBe(
      '¥1,999',
    );
  });

  it('rejects a fractional amount rather than dividing it twice', () => {
    expect(() => formatCurrency({ amount: 19.99, currency: 'USD' }, EN_US)).toThrow(
      InvalidMoneyAmountError,
    );
  });
});

describe('formatRelativeTime', () => {
  it('formats a past offset', () => {
    expect(formatRelativeTime({ value: -3, unit: 'day' }, toLocaleTag('en'))).toBe('3 days ago');
  });

  it('honours the numeric option', () => {
    expect(formatRelativeTime({ value: -1, unit: 'day' }, toLocaleTag('en'), { numeric: 'auto' })).toBe(
      'yesterday',
    );
  });
});

describe('formatList', () => {
  it('joins with the locale conjunction rather than a hardcoded one', () => {
    expect(formatList(['a', 'b', 'c'], toLocaleTag('en'))).toBe('a, b, and c');
    expect(formatList(['a', 'b', 'c'], toLocaleTag('de'))).toBe('a, b und c');
  });

  it('supports a disjunction', () => {
    expect(formatList(['a', 'b', 'c'], toLocaleTag('en'), { type: 'disjunction' })).toBe('a, b, or c');
  });
});

describe('createComparator', () => {
  it('sorts by the locale collation, not by code point', () => {
    // The canonical demonstration that the locale is actually used: German
    // treats "ä" as a variant of "a", Swedish as a letter after "z".
    expect(createComparator(toLocaleTag('de'))('ä', 'z')).toBeLessThan(0);
    expect(createComparator(toLocaleTag('sv'))('ä', 'z')).toBeGreaterThan(0);
  });

  it('is usable directly as an Array.prototype.sort comparator', () => {
    expect(['z', 'ä', 'a'].sort(createComparator(toLocaleTag('de')))).toEqual(['a', 'ä', 'z']);
    expect(['z', 'ä', 'a'].sort(createComparator(toLocaleTag('sv')))).toEqual(['a', 'z', 'ä']);
  });

  // Node has no ny collation: `new Intl.Collator('ny')` would resolve to the host's default locale.
  it('constructs with en, whose order is root’s, for a language the engine does not claim, keeping the options', () => {
    const ny = toLocaleTag('ny');
    expect(Intl.Collator.supportedLocalesOf(['ny'], { localeMatcher: 'lookup' })).toEqual([]);
    expect(getCollator(ny, { numeric: true, sensitivity: 'base' }).resolvedOptions()).toMatchObject({
      locale: 'en',
      numeric: true,
      sensitivity: 'base',
    });
    expect(['item 10', 'B', 'a', 'item 9'].sort(createComparator(ny, { numeric: true }))).toEqual(['a', 'B', 'item 9', 'item 10']);
    expect(getCollator(toLocaleTag('sv')).resolvedOptions().locale).toBe('sv');
    expect(getCollator(toLocaleTag('de-AT')).resolvedOptions().locale).toBe('de-AT');
  });
});

describe('formatter caching', () => {
  it.each([
    ['Intl.DateTimeFormat', () => getDateTimeFormat(EN_US)],
    ['Intl.NumberFormat', () => getNumberFormat(EN_US)],
    ['Intl.RelativeTimeFormat', () => getRelativeTimeFormat(EN_US)],
    ['Intl.ListFormat', () => getListFormat(EN_US)],
    ['Intl.Collator', () => getCollator(EN_US)],
  ])('reuses one %s per locale and option set', (_name, get) => {
    expect(get()).toBe(get());
  });

  it('keys the cache on the options, not the locale alone', () => {
    expect(getNumberFormat(EN_US, { style: 'percent' })).not.toBe(getNumberFormat(EN_US));
  });

  it('keys the cache on the locale, not the options alone', () => {
    expect(getNumberFormat(DE_DE)).not.toBe(getNumberFormat(EN_US));
  });
});
