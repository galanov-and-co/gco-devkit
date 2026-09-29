/**
 * S4's three FormatJS gaps (phase-7-cldr-data.md "Three FormatJS gaps S4 found"), as CLDR 48 prints them: one table
 * the Node, workerd and Chromium tests each check on their runtime's FormatJS path.
 */

/** The probe's value, date and options (scripts/probe/probe-intl.ts). */
export const NUMBER = 1234567.891;
export const DAY = Date.UTC(2026, 0, 15, 12);
export const DATE_OPTIONS = { dateStyle: 'long', timeZone: 'UTC' } as const;

/** (ii): the relative time of 3 days for the 12 that throw on a forced FormatJS path without the `other` fallback. */
export const RELATIVE_THREE_DAYS: Readonly<Record<string, string>> = {
  ab: '+3 d',
  bua: '+3 d',
  ceb: '+3 d',
  ki: '+3 d',
  myv: '+3 d',
  szl: '+3 d',
  tyv: '+3 d',
  zgh: '+3 d',
  ba: '3 көндән',
  tg: 'пас аз 3 рӯз',
  tt: '3 көннән',
  'uz-Cyrl': '3 кундан сўнг',
};

/**
 * The same 12 at 1 day: their `other` pattern (uz-Cyrl's own `one` reads alike). Node's and workerd's plural rules
 * select `other` for 3 in all but ceb, so without the fallback only ceb throws at 3 there; at 1 they select `one`,
 * which 11 of the 12 lack (uz-Cyrl holds it), and those 11 throw.
 */
export const RELATIVE_ONE_DAY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(RELATIVE_THREE_DAYS).map(([code, three]) => [code, three.replace('3', '1')]),
);

/** (i): `kmr` with its alias target `ku`'s data, every set. */
export const KMR = { number: '1.234.567,891', date: '15ê rêbendana 2026an', relativeTime: 'piştî 3 rojan', list: 'A, B û C' };

/** (iii): the he list, FormatJS's raw pattern beside ICU's hyphen; Hebrew items agree. */
export const HE_LIST = {
  formatJs: { latin2: 'A וB', latin3: 'A, B וC' },
  native: { latin2: 'A ו-B' },
  hebrew: { two: 'א וב', three: 'א, ב וג' },
};

/** `haw`'s date on the FormatJS path (it throws at intl-datetimeformat 7.5.2). */
export const HAW_DATE = '15 Ianuali 2026';

/** S4's Tier 1 gaps in workerd 2026-08-15 and Chrome 153 (results.md "Step 3.3 (S4)"): date, relative time and list. */
export const TIER1_GAPS = ['az', 'ha', 'hy', 'ig', 'is', 'ka', 'kk', 'km', 'ky', 'lo', 'mk', 'mn', 'my', 'ne', 'or', 'pa', 'ps', 'si', 'sq', 'uz', 'yo', 'zu'];
/** The 15 of them without usable number data there. */
export const TIER1_NUMBER_GAPS = ['az', 'hy', 'is', 'ka', 'kk', 'ky', 'lo', 'mk', 'my', 'ne', 'or', 'pa', 'ps', 'sq', 'uz'];

/**
 * Time zones on the FormatJS date path (decisions.md PD-88). 22:00 UTC on 15 January 2026 is already 16 January in
 * `Asia/Yerevan`, which FormatJS's time-zone data holds, at +04:00 all year: an offset FormatJS formats without data,
 * so the named zone's render is checked against its offset's.
 */
export const LATE = Date.UTC(2026, 0, 15, 22);
export const ZONE_OPTIONS = { dateStyle: 'long', timeStyle: 'short' } as const;
export const HELD_ZONE = { zone: 'Asia/Yerevan', offset: '+04:00' } as const;
/**
 * Zones FormatJS cannot format with its golden time-zone data, which Workers and browsers load: `Etc/GMT-4` fails its
 * constructor's name check, and `Europe/Kiev` resolves to `Europe/Kyiv`, which golden lacks, so FormatJS would print
 * UTC's wall time labelled GMT. Node loads all-tz, which formats both.
 */
export const REJECTED_ZONES = ['Etc/GMT-4', 'Europe/Kiev'] as const;
/** The IANA names of UTC, in any case, which FormatJS resolves to no zone or throws on: each formats as UTC. */
export const UTC_NAMES = ['Etc/UTC', 'Etc/GMT', 'GMT', 'Etc/UCT', 'Etc/Zulu', 'Etc/Universal', 'UCT', 'Zulu', 'Universal', 'etc/utc', 'ZULU'] as const;
/** Two of the zones FormatJS resolves to `Africa/Abidjan`, which formats only with the entry `readTimeZoneData` adds. */
export const ABIDJAN_LINKS = ['Atlantic/Reykjavik', 'Africa/Accra'] as const;
/** The zone name `format` prints at `LATE`. */
export const zoneLabel = (format: Intl.DateTimeFormat): string | undefined =>
  format.formatToParts(LATE).find((part) => part.type === 'timeZoneName')?.value;
/** The refusal for `zone` on `code`'s date set, which formats through FormatJS. */
export const zoneRefusal = (code: string, zone: string): string =>
  `${code}: its date set formats through FormatJS, which has no data for the time zone "${zone}"`;
