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
import { formatNumber, getNumberFormat } from '../../src/shared/format/number.js';
import { getPluralRules } from '../../src/shared/format/plural.js';
import { formatRelativeTime, getRelativeTimeFormat } from '../../src/shared/format/relative-time.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { ABIDJAN_LINKS, DATE_OPTIONS, DAY, HELD_ZONE, LATE, NUMBER, UNKNOWN_ZONE, UTC_NAMES, ZONE_OPTIONS, zoneLabel, zoneRefusal } from './cases.ts';

const tag = toLocaleTag;
const NODE_GAPS = LANGUAGES.map((l) => l.code).filter((code) => formatDataSets(code, 'node').length > 0);

describe('loadFormatData routes Node through FormatJS for the sets Node lacks', () => {
  // 41 and 27 before decision 78: ht, ny, myv, ss's kin and the rest now format a set as a format_locale Node prints.
  // 33 and 24 before decision 83: a set Node prints otherwise than the pinned FormatJS now formats through it.
  it('covers the 44: the 33 with CLDR plural rules and 11 of the 46', () => {
    expect(NODE_GAPS).toHaveLength(44);
    expect(NODE_GAPS.filter((code) => LANGUAGES.find((l) => l.code === code)?.plurals === 'cldr')).toHaveLength(33);
  });

  it('formats every listed set of each through the FormatJS class, as FormatJS prints its resolved locale', async () => {
    const checked: string[] = [];
    for (const code of NODE_GAPS) {
      await loadFormatData(code);
      for (const set of formatDataSets(code, 'node')) {
        const locale = resolveFormatLocale(code, set);
        interface Formatter { format(...args: unknown[]): string }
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
    // Not vacuous: 70 sets across the 44.
    expect(checked).toHaveLength(70);
  }, WALK_TIMEOUT_MS);

  it('keeps the engine’s own Intl for a set Node prints', async () => {
    await loadFormatData('de');
    expect(getNumberFormat(tag('de'))).toBeInstanceOf(Intl.NumberFormat);
    await loadFormatData('bm');
    expect(getListFormat(tag('bm'))).not.toBeInstanceOf(Intl.ListFormat);
  });

  // Node has no pap locale: its own Intl would format pap with the host's default locale (decisions.md PD-139).
  it('formats the number of pap, a language Node does not claim, through FormatJS', async () => {
    expect(Intl.NumberFormat.supportedLocalesOf(['pap'], { localeMatcher: 'lookup' })).toEqual([]);
    await loadFormatData('pap');
    expect(formatDataSets('pap', 'node')).toContain('number');
    expect(getNumberFormat(tag('pap'))).toBeInstanceOf(NumberFormat);
    expect(getNumberFormat(tag('pap'))).not.toBeInstanceOf(Intl.NumberFormat);
  });

  // ny, PD-139's first case, formats every set as en since decision 78: Node prints it with no data loaded.
  it('formats ny as en with the engine’s own Intl', () => {
    expect(formatDataSets('ny', 'node')).toEqual([]);
    expect(resolveFormatLocale('ny', 'number')).toBe('en');
    expect(getNumberFormat(tag('ny'))).toBeInstanceOf(Intl.NumberFormat);
  });
});

describe('a currency FormatJS’s data has a symbol for and no name', () => {
  // FormatJS's data gives pap and the rest of these 8 languages no name for USD.
  it('prints as its code, as ICU prints it, in every language Node formats numbers through FormatJS for', async () => {
    const printed: string[] = [];
    for (const code of NODE_GAPS.filter((each) => formatDataSets(each, 'node').includes('number'))) {
      await loadFormatData(code);
      printed.push(formatNumber(3, tag(code), { style: 'currency', currency: 'USD', currencyDisplay: 'name' }));
    }
    expect(printed.length).toBeGreaterThanOrEqual(8);
    expect(printed.filter((text) => !/\p{L}/u.test(text))).toEqual([]);
    expect(formatNumber(3, tag('pap'), { style: 'currency', currency: 'USD', currencyDisplay: 'name' })).toBe('3.00 USD');
  });
});

// ts, carried: its data holds only `other`, where its plural rules select `one` for 1 (myv was this case before
// decision 78 moved its relative time to ru).
describe('the production path where the set is a gap: relative time of ts in Node', () => {
  it.each(['ts'])('%s prints CLDR 48’s string, for 1 day and for 3', async (code) => {
    await loadFormatData(code);
    expect(formatRelativeTime({ value: 3, unit: 'day' }, tag(code))).toBe('+3 d');
    expect(formatRelativeTime({ value: 1, unit: 'day' }, tag(code))).toBe('+1 d');
    expect(formatRelativeTime({ value: -1, unit: 'day' }, tag(code))).toBe('-1 d');
    expect(formatRelativeTime({ value: 3, unit: 'day' }, tag(code))).not.toBe('in 3 days');
  });
});

describe('ts’s message plurals are unchanged by its relative-time data', () => {
  it('keeps one for 1, through PluralRules and pluralRuleFor, after its data loads', async () => {
    await loadFormatData('ts');
    expect(formatDataSets('ts', 'node')).toContain('relativeTime');
    expect(new Intl.PluralRules('ts').select(1)).toBe('one');
    expect(pluralRuleFor('ts').select(1)).toBe('one');
    expect(getPluralRules(tag('ts')).select(1)).toBe('one');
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
  it('refuses Mars/Olympus, a zone neither FormatJS nor the engine knows, naming the language, the set and the zone', () => {
    expect(() => at(UNKNOWN_ZONE)).toThrow(I18nError);
    expect(() => at(UNKNOWN_ZONE)).toThrow(zoneRefusal('ts', UNKNOWN_ZONE));
  });

  // GMT+0 from intl-datetimeformat 8 (the plan's CLDR 49 output); 7.x printed GMT, from the same carried ts data.
  it.each(ABIDJAN_LINKS)('formats %s, which FormatJS resolves to Africa/Abidjan, as +00:00, labelled GMT+0', (zone) => {
    expect(at(zone)).toBe(at('+00:00'));
    expect(zoneLabel(getDateTimeFormat(tag('ts'), { timeZone: zone, timeZoneName: 'short' }))).toBe('GMT+0');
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
    await expect(loadFormatData('xx')).rejects.toThrow('"xx" has no registry language, so it has no format data');
  });
});
