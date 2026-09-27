/**
 * Type-level assertions: no wrapper can be called without an explicit,
 * validated locale.
 *
 * Every line below is suppressed with `@ts-expect-error`, which **inverts**: an
 * unused `@ts-expect-error` is itself a type error, so the day a wrapper gains
 * an optional locale — or starts accepting a bare `string` — `pnpm lint:tsc`
 * goes red instead of quietly passing. An assertion written the other way round
 * (assigning a literal to a `keyof` type, say) cannot fail when the forbidden
 * member appears, and would prove nothing.
 *
 * The bodies are compiled but never executed: calling them would exercise the
 * ambient-locale path the package exists to forbid.
 */

import { describe, expect, it } from 'vitest';

import { createComparator, getCollator } from './format/collator.js';
import { formatDate, formatDateToParts, getDateTimeFormat } from './format/date.js';
import { formatList, getListFormat } from './format/list.js';
import { formatCurrency, formatNumber, getNumberFormat } from './format/number.js';
import { formatRelativeTime, getRelativeTimeFormat } from './format/relative-time.js';

function callsWithNoLocale(): void {
  // @ts-expect-error - formatDate requires an explicit locale
  formatDate(new Date(0));
  // @ts-expect-error - formatDateToParts requires an explicit locale
  formatDateToParts(new Date(0));
  // @ts-expect-error - getDateTimeFormat requires an explicit locale
  getDateTimeFormat();
  // @ts-expect-error - formatNumber requires an explicit locale
  formatNumber(1);
  // @ts-expect-error - getNumberFormat requires an explicit locale
  getNumberFormat();
  // @ts-expect-error - formatCurrency requires an explicit locale
  formatCurrency({ amount: 1, currency: 'USD' });
  // @ts-expect-error - formatRelativeTime requires an explicit locale
  formatRelativeTime({ value: -1, unit: 'day' });
  // @ts-expect-error - getRelativeTimeFormat requires an explicit locale
  getRelativeTimeFormat();
  // @ts-expect-error - formatList requires an explicit locale
  formatList(['a']);
  // @ts-expect-error - getListFormat requires an explicit locale
  getListFormat();
  // @ts-expect-error - createComparator requires an explicit locale
  createComparator();
  // @ts-expect-error - getCollator requires an explicit locale
  getCollator();
}

function callsWithAnUnvalidatedString(): void {
  // @ts-expect-error - a raw string is not a validated LocaleTag
  formatDate(new Date(0), 'en');
  // @ts-expect-error - a raw string is not a validated LocaleTag
  formatNumber(1, 'en');
  // @ts-expect-error - a raw string is not a validated LocaleTag
  formatCurrency({ amount: 1, currency: 'USD' }, 'en');
  // @ts-expect-error - a raw string is not a validated LocaleTag
  formatRelativeTime({ value: -1, unit: 'day' }, 'en');
  // @ts-expect-error - a raw string is not a validated LocaleTag
  formatList(['a'], 'en');
  // @ts-expect-error - a raw string is not a validated LocaleTag
  createComparator('en');
}

describe('every wrapper takes an explicit, validated locale', () => {
  it('does not compile a call that omits the locale', () => {
    expect(typeof callsWithNoLocale).toBe('function');
  });

  it('does not compile a call that passes an unvalidated string', () => {
    expect(typeof callsWithAnUnvalidatedString).toBe('function');
  });
});
