/**
 * S4's three FormatJS gaps in workerd, on the FormatJS path forced per language as S4's realm did: every set of each
 * language, read in Node by `readFormatData` and handed over by `vitest.workers.config.ts`, registered through
 * `registerFormatData` (phase-7-cldr-data.md Q1).
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { describe, expect, inject, it } from 'vitest';

import { registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import { formatDate } from '../../src/shared/format/date.js';
import { formatList } from '../../src/shared/format/list.js';
import { formatNumber } from '../../src/shared/format/number.js';
import { formatRelativeTime } from '../../src/shared/format/relative-time.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { DATE_OPTIONS, DAY, HAW_DATE, HE_LIST, KMR, NUMBER, RELATIVE_ONE_DAY, RELATIVE_THREE_DAYS } from '../format-data/cases.ts';

const CLASSES = {
  number: NumberFormat as unknown as FormatJsClass,
  date: DateTimeFormat as unknown as FormatJsClass,
  relativeTime: RelativeTimeFormat as unknown as FormatJsClass,
  list: ListFormat as unknown as FormatJsClass,
};
const force = (code: string): void => {
  const data = inject('assets').forced[code];
  if (data === undefined) throw new Error(`no forced data for ${code}; add it to test/workers/assets.ts`);
  registerFormatData(code, data, CLASSES);
};
const tag = toLocaleTag;

describe('the forced FormatJS path in workerd', () => {
  it('runs in workerd', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
  });

  it('prints CLDR 48’s relative time of 3 days and of 1 day for the 12 through the other fallback', () => {
    // Each language and value on its own, so a failure names every one of the 12 it hits.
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
  });

  it('formats kmr with its alias target ku’s data in every set', () => {
    force('kmr');
    expect({
      number: formatNumber(NUMBER, tag('kmr')),
      date: formatDate(DAY, tag('kmr'), DATE_OPTIONS),
      relativeTime: formatRelativeTime({ value: 3, unit: 'day' }, tag('kmr')),
      list: formatList(['A', 'B', 'C'], tag('kmr')),
    }).toEqual(KMR);
  });

  it('prints the he list’s FormatJS form beside ICU’s, and both agree on Hebrew items', () => {
    expect(new Intl.ListFormat('he').format(['A', 'B'])).toBe(HE_LIST.native.latin2);
    force('he');
    expect(formatList(['A', 'B'], tag('he'))).toBe(HE_LIST.formatJs.latin2);
    expect(formatList(['A', 'B', 'C'], tag('he'))).toBe(HE_LIST.formatJs.latin3);
    expect(formatList(['א', 'ב', 'ג'], tag('he'))).toBe(HE_LIST.hebrew.three);
    expect(new Intl.ListFormat('he').format(['א', 'ב', 'ג'])).toBe(HE_LIST.hebrew.three);
  });

  it('prints haw’s date', () => {
    force('haw');
    expect(formatDate(DAY, tag('haw'), DATE_OPTIONS)).toBe(HAW_DATE);
  });

  it('passes the chain check for ba and uz-Cyrl, and for new’s date, resolved to its proxy ne', () => {
    expect(() => force('ba')).not.toThrow();
    expect(() => force('uz-Cyrl')).not.toThrow();
    expect(() => force('new')).not.toThrow();
    expect(new DateTimeFormat('ne').resolvedOptions().locale).toBe('ne');
  });

  it('keeps ceb’s PluralRules select(3) at one after its data loads', () => {
    force('ceb');
    expect(new Intl.PluralRules('ceb').select(3)).toBe('one');
  });
});
