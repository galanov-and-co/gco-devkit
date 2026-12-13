/**
 * S4's three FormatJS gaps in Node, on the FormatJS path forced per language as S4's realm did: every set of each
 * language registered through `registerFormatData`, whatever Node prints (phase-7-cldr-data.md Q1).
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { describe, expect, it } from 'vitest';

import { readFormatData } from '../../src/build/format-data.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import { I18nError } from '../../src/shared/errors.js';
import { formatDate } from '../../src/shared/format/date.js';
import { formatList } from '../../src/shared/format/list.js';
import { formatNumber } from '../../src/shared/format/number.js';
import { formatRelativeTime } from '../../src/shared/format/relative-time.js';
import { registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { FORMAT_DATA_TIMEOUT_MS, WALK_TIMEOUT_MS } from '../timeouts.ts';
import { DATE_OPTIONS, DAY, HAW_DATE, HE_LIST, KMR, NUMBER, RELATIVE_ONE_DAY, RELATIVE_THREE_DAYS } from './cases.ts';

const CLASSES = {
  number: NumberFormat as unknown as FormatJsClass,
  date: DateTimeFormat as unknown as FormatJsClass,
  relativeTime: RelativeTimeFormat as unknown as FormatJsClass,
  list: ListFormat as unknown as FormatJsClass,
};
const force = (code: string): void => registerFormatData(code, readFormatData(code, FORMAT_DATA_SETS), CLASSES);
const tag = toLocaleTag;

describe('the forced FormatJS path in Node', () => {
  it('prints CLDR 48’s relative time of 3 days and of 1 day for the 9 through the other fallback', () => {
    // Each language and value on its own, so a failure names every one of the 9 it hits.
    const print = (code: string, value: number) => {
      try {
        return formatRelativeTime({ value, unit: 'day' }, tag(code));
      } catch (error) {
        return { threw: (error as Error).message };
      }
    };
    const printed = Object.fromEntries(
      Object.keys(RELATIVE_THREE_DAYS).map((code) => {
        force(code);
        return [code, { three: print(code, 3), one: print(code, 1) }];
      }),
    );
    expect(printed).toEqual(
      Object.fromEntries(
        Object.keys(RELATIVE_THREE_DAYS).map((code) => [code, { three: RELATIVE_THREE_DAYS[code], one: RELATIVE_ONE_DAY[code] }]),
      ),
    );
  }, WALK_TIMEOUT_MS);

  it('formats kmr with its alias target ku’s data in every set', () => {
    force('kmr');
    expect({
      number: formatNumber(NUMBER, tag('kmr')),
      date: formatDate(DAY, tag('kmr'), DATE_OPTIONS),
      relativeTime: formatRelativeTime({ value: 3, unit: 'day' }, tag('kmr')),
      list: formatList(['A', 'B', 'C'], tag('kmr')),
    }).toEqual(KMR);
  }, FORMAT_DATA_TIMEOUT_MS);

  it('formats an ar-XB page’s bundled sets with ar’s data, as ar (PD-108)', () => {
    const sets = ['date', 'list'] as const;
    registerFormatData('ar-XB', readFormatData('ar-XB', sets), CLASSES);
    registerFormatData('ar', readFormatData('ar', sets), CLASSES);
    const print = (code: string) => ({ date: formatDate(DAY, tag(code), DATE_OPTIONS), list: formatList(['A', 'B', 'C'], tag(code)) });
    expect(print('ar-XB')).toEqual(print('ar'));
    expect(print('ar-XB').list).toContain(' و');
  }, FORMAT_DATA_TIMEOUT_MS);

  it('prints the he list on the FormatJS path as ICU does, Latin items and Hebrew ones', () => {
    expect(new Intl.ListFormat('he').format(['A', 'B'])).toBe(HE_LIST.latin.two);
    force('he');
    expect(formatList(['A', 'B'], tag('he'))).toBe(HE_LIST.latin.two);
    expect(formatList(['A', 'B', 'C'], tag('he'))).toBe(HE_LIST.latin.three);
    expect(formatList(['א', 'ב'], tag('he'))).toBe(HE_LIST.hebrew.two);
    expect(formatList(['א', 'ב', 'ג'], tag('he'))).toBe(HE_LIST.hebrew.three);
    expect(new Intl.ListFormat('he').format(['א', 'ב', 'ג'])).toBe(HE_LIST.hebrew.three);
  }, FORMAT_DATA_TIMEOUT_MS);

  it('prints haw’s date', () => {
    force('haw');
    expect(formatDate(DAY, tag('haw'), DATE_OPTIONS)).toBe(HAW_DATE);
  }, FORMAT_DATA_TIMEOUT_MS);

  it('passes the chain check for ba and uz-Cyrl, and for new’s date, resolved to its proxy ne', () => {
    expect(() => force('ba')).not.toThrow();
    expect(() => force('uz-Cyrl')).not.toThrow();
    expect(() => force('new')).not.toThrow();
    expect(new DateTimeFormat('ne').resolvedOptions().locale).toBe('ne');
  }, FORMAT_DATA_TIMEOUT_MS);
});

describe('the chain check', () => {
  it('throws naming the language and set when a formatter resolves off the chain', () => {
    force('tr');
    // No data for mt: FormatJS resolves the realm's default locale instead, and the check names it.
    const refused = (() => {
      try {
        registerFormatData('mt', { number: [] }, CLASSES);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(refused).toBeInstanceOf(I18nError);
    expect((refused as Error).message).toMatch(/^mt: its number data did not register for "mt"; FormatJS resolved "[a-z-]+" instead$/);
  }, FORMAT_DATA_TIMEOUT_MS);
});
