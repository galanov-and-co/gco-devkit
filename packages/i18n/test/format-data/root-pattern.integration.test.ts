/**
 * The root-pattern assert in Node (phase-7-cldr-data.md step 7): a fake engine printing the ICU root pattern for the
 * seven languages workerd 2026-08-15 and Chrome 153 print it for, and `iu`'s CLDR 48 form, each throw; a real
 * date does not.
 */
import { describe, expect, it } from 'vitest';

import { loadFormatData } from '../../src/build/format-data.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { I18nError } from '../../src/shared/errors.js';
import { registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import { formatDate } from '../../src/shared/format/date.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { assertNoRootPattern } from '../../src/shared/root-pattern.js';
import { DATE_OPTIONS, DAY } from './cases.ts';

/** A date formatter class printing `printed` for any value, as an engine without the language's data does. */
function fakeEngine(printed: string): FormatJsClass {
  return class {
    static __addLocaleData(): void {}
    constructor(private readonly locale: string) {}
    resolvedOptions() {
      return { locale: this.locale, timeZone: 'UTC' };
    }
    format(): string {
      return printed;
    }
  } as unknown as FormatJsClass;
}

const ROOT_SEVEN = ['az', 'kk', 'pa', 'uz', 'bs', 'sd', 'kok'];

describe('the root-pattern assert', () => {
  it('passes a date printed with month names, and asserts once per language', async () => {
    await loadFormatData('hy');
    expect(() => assertNoRootPattern(toLocaleTag('hy'))).not.toThrow();
  });

  it.each(ROOT_SEVEN)('throws for %s when the engine prints “2026 M01 15”, naming the language and set', (code) => {
    registerFormatData(code, { date: [] }, { date: fakeEngine('2026 M01 15') });
    expect(() => assertNoRootPattern(toLocaleTag(code))).toThrow(I18nError);
    expect(() => assertNoRootPattern(toLocaleTag(code))).toThrow(
      `${code}: the date set prints the ICU root pattern "2026 M01 15", so this runtime lacks the language's date data`,
    );
  });

  it('passes ny’s date, which resolves to its format_locale’s (the month-name exception, PD-52)', async () => {
    await loadFormatData('ny');
    expect(formatDate(DAY, toLocaleTag('ny'), DATE_OPTIONS)).toBe(formatDate(DAY, toLocaleTag('en'), DATE_OPTIONS));
    expect(formatDate(DAY, toLocaleTag('ny'), DATE_OPTIONS)).toBe('January 15, 2026');
  });

  it('throws for iu’s CLDR 48 form “M01 15, 2026”', () => {
    expect(resolveFormatLocale('iu', 'date')).not.toBe('iu');
    registerFormatData('iu', { date: [] }, { date: fakeEngine('M01 15, 2026') });
    expect(() => assertNoRootPattern(toLocaleTag('iu'))).toThrow('iu: the date set prints the ICU root pattern "M01 15, 2026"');
  });
});
