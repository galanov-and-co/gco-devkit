/**
 * The date path on React Native, where the `./react-native` entry keeps the `Intl.DateTimeFormat` Hermes installed
 * before FormatJS's replaces the global. Each case runs in this realm as on a phone: the global is FormatJS's class
 * with its golden zone data, and the kept class is a stand-in built on Node's own, so a case can give it a default
 * zone, a zone it rejects, no range methods or no locales.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readFormatData, readTimeZoneData } from '../../build/format-data.js';
import { resolveFormatLocale } from '../../registry/format-locale.js';
import { DATE_CALENDARS } from '../../registry/format.generated.js';
import { LANGUAGES } from '../../registry/languages.js';
import { toLocaleTag } from '../locale.js';
import { clearFormatterCaches } from './cache.js';
import { calendarTag, formatDate, formatDateToParts, getDateTimeFormat } from './date.js';
import { keepHermesDateTimeFormat, keptHermesDateTimeFormat } from './kept-hermes.js';

/** Where the entry keeps Hermes's class: a registered symbol on the global, so an entry evaluated again finds it. */
const KEPT = Symbol.for('@galanov-and-co/i18n/hermes-date-time-format');
const Native = Intl.DateTimeFormat;
const FormatJs = DateTimeFormat as unknown as typeof Intl.DateTimeFormat & {
  __addLocaleData(...data: unknown[]): void;
  __addTZData(data: unknown): void;
};

const INSTANT = Date.UTC(2026, 0, 15, 12);
const LONG = { dateStyle: 'long', timeZone: 'UTC' } as const;
const tag = toLocaleTag;
const native = (locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => new Native(locale, options);

type Construction = [locale: string | undefined, options: Intl.DateTimeFormatOptions | undefined];

/** A stand-in for Hermes's class: Node's own, recording each construction. */
class Recording extends Native {
  static readonly built: Construction[] = [];
  constructor(locale?: string, options?: Intl.DateTimeFormatOptions) {
    super(locale, options);
    Recording.built.push([locale, options === undefined ? undefined : { ...options }]);
  }
}

/** A stand-in that claims no locale, as Hermes would for a language its platform has no data for. */
class Unclaiming extends Recording {
  static override supportedLocalesOf(): string[] {
    return [];
  }
}

/** A stand-in whose default zone is `zone`, as Hermes's is the device's. */
const inZone = (zone: string): typeof Intl.DateTimeFormat =>
  class extends Native {
    constructor(locale?: string, options?: Intl.DateTimeFormatOptions) {
      super(locale, { timeZone: zone, ...options });
    }
  } as typeof Intl.DateTimeFormat;

/**
 * A stand-in whose `formatToParts` splits a `shortOffset` zone name as Hermes on iOS does (measured on 26.5):
 * `GMT+7` comes back as `GMT` (`timeZoneName`), `+` (`literal`) and `7` (`minute`).
 */
class SplitOffset extends Native {
  override formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] {
    return super.formatToParts(date).flatMap((part) => {
      const offset = part.type === 'timeZoneName' ? /^GMT([+-])(.+)$/u.exec(part.value) : null;
      if (offset === null) return [part];
      return [
        { type: 'timeZoneName', value: 'GMT' },
        { type: 'literal', value: offset[1]! },
        { type: 'minute', value: offset[2]! },
      ];
    });
  }
}

/** A stand-in without `formatRange` and `formatRangeToParts`, which Hermes's documentation lists as unsupported. */
class NoRange extends Native {}
Object.defineProperty(NoRange.prototype, 'formatRange', { value: undefined });
Object.defineProperty(NoRange.prototype, 'formatRangeToParts', { value: undefined });

/** A stand-in whose platform data lacks `rejected` (a device tzdata older than the zone): passing one throws. */
const rejecting = (rejected: readonly string[]): typeof Intl.DateTimeFormat =>
  class extends Native {
    constructor(locale?: string, options?: Intl.DateTimeFormatOptions) {
      if (options?.timeZone !== undefined && rejected.includes(options.timeZone)) throw new RangeError(`Invalid time zone: ${options.timeZone}`);
      super(locale, options);
    }
  } as typeof Intl.DateTimeFormat;

const keep = (Class: unknown): void => {
  (globalThis as Record<symbol, unknown>)[KEPT] = Class;
};

/** The phone's global: FormatJS's class, set as the entry's force import sets it. */
const formatJsGlobal = (): void => {
  Object.defineProperty(Intl, 'DateTimeFormat', { value: FormatJs, writable: true, configurable: true });
};

beforeAll(() => {
  FormatJs.__addTZData(readTimeZoneData('golden'));
  for (const code of ['en', 'de', 'ar', 'en-XA', 'th', 'fa', 'ps']) FormatJs.__addLocaleData(...(readFormatData(code, ['date']).date ?? []));
});

beforeEach(() => {
  Recording.built.length = 0;
  clearFormatterCaches();
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[KEPT];
  Object.defineProperty(Intl, 'DateTimeFormat', { value: Native, writable: true, configurable: true });
  clearFormatterCaches();
});

describe('a language whose calendar FormatJS cannot print, with Hermes’s class kept', () => {
  beforeEach(() => {
    formatJsGlobal();
    keep(Recording);
  });

  it('builds the kept class for the calendar’s -u-ca- tag, never the calendar option', () => {
    const built = (code: string): Construction[] => {
      Recording.built.length = 0;
      getDateTimeFormat(tag(code), LONG);
      return Recording.built.filter(([locale]) => locale !== undefined);
    };
    expect(built('th')).toEqual([['th-u-ca-buddhist', LONG]]);
    expect(built('fa')).toEqual([['fa-u-ca-persian', LONG]]);
    expect(built('ps')).toEqual([['ps-u-ca-persian', LONG]]);
    // azb's dates format as fa's (FORMAT_PROXIES): the tag is its resolved date locale's.
    expect(built('azb')).toEqual([['fa-u-ca-persian', LONG]]);
  });

  it('prints through the kept class in formatDate, formatDateToParts and getDateTimeFormat', () => {
    expect(formatDate(INSTANT, tag('th'), LONG)).toBe('15 มกราคม 2569');
    expect(formatDateToParts(INSTANT, tag('fa'), LONG).find((part) => part.type === 'year')?.value).toBe('۱۴۰۴');
    expect(getDateTimeFormat(tag('azb'), LONG).format(INSTANT)).toBe('۲۵ دی ۱۴۰۴');
    expect(getDateTimeFormat(tag('th'), LONG)).toBeInstanceOf(Recording);
  });

  it('puts a caller’s calendar into the tag and takes the option out', () => {
    getDateTimeFormat(tag('th'), { ...LONG, calendar: 'gregory' });
    expect(Recording.built.filter(([locale]) => locale !== undefined)).toEqual([['th-u-ca-gregory', LONG]]);
  });

  it('takes a regional tag’s calendar from its region’s first in CLDR where CLDR has the locale, else from its language', () => {
    const built = (code: string): Construction[] => {
      Recording.built.length = 0;
      getDateTimeFormat(tag(code), LONG);
      return Recording.built.filter(([locale]) => locale !== undefined);
    };
    expect(built('th-TH')).toEqual([['th-TH-u-ca-buddhist', LONG]]);
    expect(built('fa-IR')).toEqual([['fa-IR-u-ca-persian', LONG]]);
    // AF prefers the Persian calendar, though fa's likely region is IR; PK prefers the Gregorian.
    expect(built('fa-AF')).toEqual([['fa-AF-u-ca-persian', LONG]]);
    expect(built('ps-AF')).toEqual([['ps-AF-u-ca-persian', LONG]]);
    expect(built('ps-PK')).toEqual([]);
    expect(getDateTimeFormat(tag('ps-PK'), LONG)).toBeInstanceOf(FormatJs);
    // CLDR has no th-IR or fa-US: the language decides, as an engine's own ICU resolves them to th and fa.
    expect(built('th-IR')).toEqual([['th-IR-u-ca-buddhist', LONG]]);
    expect(built('fa-US')).toEqual([['fa-US-u-ca-persian', LONG]]);
    // A script before the region: no regional locale of CLDR's, so the language decides.
    expect(built('ps-Arab-PK')).toEqual([['ps-Arab-PK-u-ca-persian', LONG]]);
    // The engine's own ICU agrees on each: the calendar a phone prints is the web's.
    const printed = {
      'th-IR': 'buddhist',
      'fa-US': 'persian',
      'fa-AF': 'persian',
      'ps-PK': 'gregory',
      'ps-Arab-PK': 'persian',
    };
    for (const [code, calendar] of Object.entries(printed)) {
      expect(native(code, LONG).resolvedOptions().calendar, code).toBe(calendar);
    }
  });

  it('leaves every other language on FormatJS’s class', () => {
    for (const code of ['en', 'de', 'ar', 'en-XA']) {
      expect(getDateTimeFormat(tag(code), LONG), code).toBeInstanceOf(FormatJs);
    }
    expect(Recording.built.filter(([locale]) => locale !== undefined)).toEqual([]);
  });

  it('keeps FormatJS, in the language, where the kept class claims no locale', () => {
    keep(Unclaiming);
    const format = getDateTimeFormat(tag('th'), LONG);
    expect(format).toBeInstanceOf(FormatJs);
    expect(format.resolvedOptions().locale).toBe('th');
    expect(format.format(INSTANT)).toBe(new FormatJs('th', LONG).format(INSTANT));
  });
});

describe('without the ./react-native entry', () => {
  it('builds the engine’s class for the plain tag, as before', () => {
    Object.defineProperty(Intl, 'DateTimeFormat', { value: Recording, writable: true, configurable: true });
    getDateTimeFormat(tag('th'), LONG);
    expect(Recording.built).toEqual([['th', LONG]]);
  });

  it('prints the calendar DATE_CALENDARS names in every language whose date locale it names', () => {
    const year = (parts: Intl.DateTimeFormatPart[]): string | undefined => parts.find((part) => part.type === 'year')?.value;
    const codes = LANGUAGES.map((language) => language.code).filter((code) => resolveFormatLocale(code, 'date') in DATE_CALENDARS);
    expect(codes.sort()).toEqual(['azb', 'fa', 'ps', 'th']);
    for (const code of codes) {
      const locale = resolveFormatLocale(code, 'date');
      const expected = year(native(`${locale}-u-ca-${DATE_CALENDARS[locale]!}`, LONG).formatToParts(INSTANT));
      expect(expected, code).not.toBe(year(native(`${locale}-u-ca-gregory`, LONG).formatToParts(INSTANT)));
      expect(year(formatDateToParts(INSTANT, tag(code), LONG)), code).toBe(expected);
    }
  });
});

describe('the zone of a date formatted without one, with Hermes’s class kept', () => {
  beforeEach(formatJsGlobal);

  it('is the kept class’s default, the device’s, in every language', () => {
    // A zone whose day differs at this instant from UTC’s and from any host east of UTC: FormatJS’s own default is
    // UTC on Hermes and the host’s in Node, and neither may pass for the device’s.
    keep(inZone('America/Los_Angeles'));
    const morning = Date.UTC(2026, 0, 16, 4);
    expect(formatDate(morning, tag('en'), { dateStyle: 'long' })).toBe('January 15, 2026');
    expect(formatDate(morning, tag('th'), { dateStyle: 'long' })).toBe('15 มกราคม 2569');
  });

  it('prints a zone outside FormatJS’s loaded data at its wall time and offset where Hermes splits the offset’s parts', () => {
    keep(SplitOffset);
    const options = { timeStyle: 'long', timeZone: 'Europe/Kyiv' } as const;
    for (const at of [0, INSTANT, Date.UTC(2026, 6, 1, 12, 34, 56)]) {
      expect(formatDate(at, tag('en'), options), String(at)).toBe(native('en', options).format(at).replace(' ', '\u202f'));
    }
    expect(formatDate(INSTANT, tag('en'), { timeStyle: 'long', timeZone: 'Asia/Kolkata' })).toBe('5:30:00\u202fPM GMT+5:30');
  });

  it('prints a device zone outside FormatJS’s loaded data at its wall time, and an unknown one without a throw', () => {
    keep(inZone('Europe/Kyiv'));
    expect(formatDateToParts(0, tag('en'), { timeStyle: 'long' }).find((part) => part.type === 'hour')?.value).toBe('3');
    expect(formatDateToParts(0, tag('th'), { timeStyle: 'long' }).find((part) => part.type === 'hour')?.value).toBe('3');
    clearFormatterCaches();
    keep(inZone('Antarctica/Troll'));
    for (const code of ['en', 'th']) {
      expect(() => formatDate(0, tag(code), { timeStyle: 'long' }), code).not.toThrow();
    }
    // Troll keeps UTC+2 in the southern winter: its wall time, under its offset label.
    const july = Date.UTC(2026, 6, 1);
    expect(formatDate(july, tag('en'), { timeStyle: 'long' })).toBe('2:00:00 AM GMT+2');
  });
});

describe('keeping the class', () => {
  it('keeps the first class it is given, so an entry evaluated again keeps it', () => {
    keepHermesDateTimeFormat(Recording as unknown as typeof Intl.DateTimeFormat);
    keepHermesDateTimeFormat(Unclaiming as unknown as typeof Intl.DateTimeFormat);
    expect(keptHermesDateTimeFormat()).toBe(Recording);
  });

  it('keeps nothing when the global is already FormatJS’s', () => {
    keepHermesDateTimeFormat(FormatJs);
    expect(keptHermesDateTimeFormat()).toBeUndefined();
  });
});

describe('a passed zone FormatJS’s loaded data holds, with the kept class', () => {
  beforeEach(() => {
    formatJsGlobal();
    keep(Native);
  });

  it('formats as FormatJS formats it, its zone name included', () => {
    const options = { hour: 'numeric', timeZoneName: 'long', timeZone: 'America/Los_Angeles' } as const;
    expect(formatDate(INSTANT, tag('en'), options)).toBe(new FormatJs('en', options).format(INSTANT));
    expect(formatDate(INSTANT, tag('en'), options)).toContain('Pacific Standard Time');
  });
});

describe('a passed zone the kept class rejects', () => {
  beforeEach(() => {
    formatJsGlobal();
    keep(rejecting(['Europe/Berlin', 'Europe/Kyiv', 'America/Ciudad_Juarez']));
  });

  it('takes FormatJS with the zone as given, as before: th’s date in Gregorian', () => {
    // th's alone: en never asks the kept class for a zone FormatJS's loaded data holds.
    const options = { dateStyle: 'long', timeStyle: 'long', timeZone: 'Europe/Berlin' } as const;
    expect(formatDate(INSTANT, tag('th'), options)).toBe(new FormatJs('th', options).format(INSTANT));
  });

  it('throws RangeError, as before, for a zone FormatJS lacks too', () => {
    for (const zone of ['Europe/Kyiv', 'America/Ciudad_Juarez']) {
      for (const code of ['en', 'th']) {
        expect(() => formatDate(INSTANT, tag(code), { dateStyle: 'long', timeZone: zone }), `${code} ${zone}`).toThrow(RangeError);
      }
    }
  });
});

describe('an option the kept class rejects, its zone one it knows', () => {
  /** A stand-in whose platform rejects `shortOffset` names, a zone or none given. */
  class NoShortOffset extends Native {
    constructor(locale?: string, options?: Intl.DateTimeFormatOptions) {
      if (options?.timeZoneName === 'shortOffset') throw new RangeError('Invalid timeZoneName: shortOffset');
      super(locale, options);
    }
  }

  beforeEach(() => {
    formatJsGlobal();
    keep(NoShortOffset);
  });

  it('throws the kept class’s RangeError, never a Gregorian date through FormatJS', () => {
    const options = { year: 'numeric', month: 'long', day: 'numeric', timeZoneName: 'shortOffset' } as const;
    expect(() => formatDate(INSTANT, tag('th'), { ...options, timeZone: 'Asia/Bangkok' })).toThrow(RangeError);
    // Without a zone the call is given the device's, which the kept class knows.
    expect(() => formatDate(INSTANT, tag('th'), options)).toThrow(RangeError);
  });
});

describe('a range on the kept class', () => {
  beforeEach(() => {
    formatJsGlobal();
    keep(NoRange);
  });

  it('prints both ends in the language’s calendar where the kept class has no range methods', () => {
    const format = getDateTimeFormat(tag('th'), LONG);
    const end = Date.UTC(2026, 1, 20, 12);
    const parts = format.formatRangeToParts(INSTANT, end);
    expect(parts.filter((part) => part.type === 'year').map(({ value, source }) => [value, source])).toEqual([
      ['2569', 'startRange'],
      ['2569', 'endRange'],
    ]);
    expect(format.formatRange(INSTANT, end)).toBe(`15 มกราคม 2569 – ${native('th-u-ca-buddhist', LONG).format(end)}`);
    expect(format.formatRange(INSTANT, INSTANT + 1000)).toBe('15 มกราคม 2569');
  });
});

describe('the calendar tag', () => {
  it('sets the -u-ca- key, replacing one the locale carries and keeping its other keys whole', () => {
    expect(calendarTag('th', 'buddhist')).toBe('th-u-ca-buddhist');
    expect(calendarTag('th-u-ca-gregory-nu-thai', 'buddhist')).toBe('th-u-ca-buddhist-nu-thai');
    // A key whose value starts with "ca" (Chakma digits) is not a calendar key.
    expect(calendarTag('th-u-nu-cakm', 'buddhist')).toBe('th-u-ca-buddhist-nu-cakm');
  });
});
