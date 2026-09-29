/**
 * Node's formatting through FormatJS for the sets Node lacks (D13, option B; phase-7-cldr-data.md step 6): the
 * production path, `./build`'s `loadFormatData`, per language and data set.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadFormatData, readTimeZoneData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { pluralRuleFor, resolveFormatLocale } from '../../src/registry/format-locale.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { I18nError } from '../../src/shared/errors.js';
import { clearFormatterCaches } from '../../src/shared/format/cache.js';
import { formatDate, getDateTimeFormat } from '../../src/shared/format/date.js';
import { getListFormat } from '../../src/shared/format/list.js';
import { getNumberFormat } from '../../src/shared/format/number.js';
import { getPluralRules } from '../../src/shared/format/plural.js';
import { formatRelativeTime, getRelativeTimeFormat } from '../../src/shared/format/relative-time.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { ABIDJAN_LINKS, DATE_OPTIONS, DAY, HELD_ZONE, LATE, NUMBER, UTC_NAMES, ZONE_OPTIONS, zoneLabel, zoneRefusal } from './cases.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const tag = toLocaleTag;
const NODE_GAPS = LANGUAGES.map((l) => l.code).filter((code) => formatDataSets(code, 'node').length > 0);

describe('loadFormatData routes Node through FormatJS for the sets Node lacks', () => {
  it('covers the 46: the 28 with CLDR plural rules and 18 of the 65', () => {
    expect(NODE_GAPS).toHaveLength(46);
    expect(NODE_GAPS.filter((code) => LANGUAGES.find((l) => l.code === code)?.plurals === 'cldr')).toHaveLength(28);
  });

  it('formats every listed set of each through the FormatJS class, as FormatJS prints its resolved locale', async () => {
    const checked: string[] = [];
    for (const code of NODE_GAPS) {
      await loadFormatData(code);
      for (const set of formatDataSets(code, 'node')) {
        const locale = resolveFormatLocale(code, set);
        type Formatter = { format(...args: unknown[]): string };
        const [actual, expected] = {
          number: () => [getNumberFormat(tag(code)), new NumberFormat(locale)],
          date: () => [getDateTimeFormat(tag(code), DATE_OPTIONS), new DateTimeFormat(locale, DATE_OPTIONS)],
          relativeTime: () => [getRelativeTimeFormat(tag(code)), new RelativeTimeFormat(locale)],
          list: () => [getListFormat(tag(code)), new ListFormat(locale)],
        }[set]() as unknown as [Formatter, Formatter];
        expect(actual.constructor, `${code} ${set}`).toBe(expected.constructor);
        const args = { number: [NUMBER], date: [DAY], relativeTime: [3, 'day'], list: [['A', 'B', 'C']] }[set];
        expect(actual.format(...args), `${code} ${set}`).toBe(expected.format(...args));
        checked.push(`${code}.${set}`);
      }
    }
    // Not vacuous: every language lists its list set, and 9 also their dates or relative time.
    expect(checked.length).toBeGreaterThanOrEqual(46 + 18);
  }, WALK_TIMEOUT_MS);

  it('keeps the engine’s own Intl for a set Node prints', async () => {
    await loadFormatData('de');
    expect(getNumberFormat(tag('de'))).toBeInstanceOf(Intl.NumberFormat);
    expect(getListFormat(tag('ny'))).not.toBeInstanceOf(Intl.ListFormat);
    expect(getNumberFormat(tag('ny'))).toBeInstanceOf(Intl.NumberFormat);
  });
});

describe('the production path where the set is a gap: relative time of ab and myv in Node', () => {
  it.each(['ab', 'myv'])('%s prints CLDR 48’s string, for 1 day and for 3', async (code) => {
    await loadFormatData(code);
    expect(formatRelativeTime({ value: 3, unit: 'day' }, tag(code))).toBe('+3 d');
    expect(formatRelativeTime({ value: 1, unit: 'day' }, tag(code))).toBe('+1 d');
    expect(formatRelativeTime({ value: -1, unit: 'day' }, tag(code))).toBe('-1 d');
    expect(formatRelativeTime({ value: 3, unit: 'day' }, tag(code))).not.toBe('in 3 days');
  });
});

describe('ceb’s message plurals are unchanged by its relative-time data', () => {
  it('keeps one for 3, through PluralRules and pluralRuleFor, after its data loads', async () => {
    await loadFormatData('ceb');
    expect(new Intl.PluralRules('ceb').select(3)).toBe('one');
    expect(pluralRuleFor('ceb').select(3)).toBe('one');
    expect(getPluralRules(tag('ceb')).select(3)).toBe('one');
  });
});

describe('PD-88: time zones on the FormatJS date path, in Node (ts, whose date Node lacks)', () => {
  const at = (timeZone?: string) => formatDate(LATE, tag('ts'), timeZone === undefined ? ZONE_OPTIONS : { ...ZONE_OPTIONS, timeZone });
  beforeAll(() => loadFormatData('ts'));

  it('formats a named zone the time-zone data holds as its offset: Asia/Yerevan, a day after UTC', () => {
    expect(getDateTimeFormat(tag('ts'), { timeZone: HELD_ZONE.zone })).toBeInstanceOf(DateTimeFormat);
    expect(at(HELD_ZONE.zone)).toBe(at(HELD_ZONE.offset));
    expect(at(HELD_ZONE.zone)).not.toBe(at('UTC'));
  });

  // With all-tz Node formats every zone its Intl lists: only a name no zone database holds is left to refuse.
  it('refuses Mars/Olympus, a zone FormatJS cannot format, naming the language, the set and the zone', () => {
    expect(() => at('Mars/Olympus')).toThrow(I18nError);
    expect(() => at('Mars/Olympus')).toThrow(zoneRefusal('ts', 'Mars/Olympus'));
  });

  it.each(ABIDJAN_LINKS)('formats %s, which FormatJS resolves to Africa/Abidjan, as +00:00, labelled GMT', (zone) => {
    expect(at(zone)).toBe(at('+00:00'));
    expect(zoneLabel(getDateTimeFormat(tag('ts'), { timeZone: zone, timeZoneName: 'short' }))).toBe('GMT');
  });

  it.each(UTC_NAMES)('formats %s, a name of UTC, as UTC', (zone) => {
    expect(at(zone)).toBe(at('UTC'));
  });

  it('formats Europe/Kyiv, which golden lacks, from all-tz: +02:00 in January, explicitly and as the engine’s zone', () => {
    const holds = (set: 'golden' | 'all') => (readTimeZoneData(set) as { zones: string[] }).zones.some((z) => z.startsWith('Europe/Kyiv|'));
    expect([holds('golden'), holds('all')]).toEqual([false, true]);
    expect(at('Europe/Kyiv')).toBe(at('+02:00'));
    withTz('Europe/Kyiv', () => expect(at()).toBe(at('+02:00')));
  });

  it('formats a date given no zone in the engine’s zone, not UTC: TZ=Asia/Yerevan', () => {
    withTz(HELD_ZONE.zone, () => {
      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(HELD_ZONE.zone);
      expect(at()).toBe(at(HELD_ZONE.offset));
    });
  });
});

/** Runs `body` with the process in `zone`, the formatter caches cleared on the way in and out. */
function withTz(zone: string, body: () => void): void {
  const before = process.env['TZ'];
  process.env['TZ'] = zone;
  clearFormatterCaches();
  try {
    body();
  } finally {
    if (before === undefined) delete process.env['TZ'];
    else process.env['TZ'] = before;
    clearFormatterCaches();
  }
}

describe('loadFormatData refuses a tag outside the registry', () => {
  it('throws I18nError naming it', async () => {
    await expect(loadFormatData('xx')).rejects.toThrow('"xx" is not a registry language or pseudo-locale');
  });
});
