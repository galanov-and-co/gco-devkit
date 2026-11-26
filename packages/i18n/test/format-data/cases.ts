/**
 * S4's three FormatJS gaps (phase-7-cldr-data.md "Three FormatJS gaps S4 found"), as CLDR 48 prints them: one table
 * the Node, workerd and Chromium tests each check on their runtime's FormatJS path.
 */

/** The probe's value, date and options (scripts/probe/probe-intl.ts). */
export const NUMBER = 1234567.891;
export const DAY = Date.UTC(2026, 0, 15, 12);
export const DATE_OPTIONS = { dateStyle: 'long', timeZone: 'UTC' } as const;

/**
 * (ii): the relative time of 3 days for the 9 registry languages that throw on a forced FormatJS path without the
 * `other` fallback: 8 of S4's 12 (PD-133 excluded ab, bua and ceb; myv formats its relative time as ru since decision
 * 78, whose data holds `one`), and ts, whose carried data holds only `other` where its plural rules select `one`.
 */
export const RELATIVE_THREE_DAYS: Readonly<Record<string, string>> = {
  ki: '+3 d',
  szl: '+3 d',
  tyv: '+3 d',
  zgh: '+3 d',
  ts: '+3 d',
  ba: '3 көндән',
  tg: 'пас аз 3 рӯз',
  tt: '3 көннән',
  'uz-Cyrl': '3 кундан сўнг',
};

/** myv's relative time of 3 days: ru's, the format_locale it formats the set as since decision 78. */
export const MYV_THREE_DAYS = 'через 3 дня';

/**
 * The same 9 at 1 day: their `other` pattern (uz-Cyrl's own `one` reads alike). Node's and workerd's plural rules
 * select `other` for 3 in all 9, so none throws at 3 there; at 1 they select `one`, which 8 of the 9 lack (uz-Cyrl
 * holds it), and those 8 throw without the fallback.
 */
export const RELATIVE_ONE_DAY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(RELATIVE_THREE_DAYS).map(([code, three]) => [code, three.replace('3', '1')]),
);

/** (i): `kmr` with its alias target `ku`'s data, every set. */
export const KMR = { number: '1.234.567,891', date: '15ê rêbendana 2026an', relativeTime: 'piştî 3 rojan', list: 'A, B û C' };

/**
 * (iii): the he list as ICU prints it, `ו-` before a Latin item and `ו` before a Hebrew one. FormatJS prints the same
 * from intl-listformat 8.4.0; before it, CLDR's pattern as written (`A וB`).
 */
export const HE_LIST = {
  latin: { two: 'A ו-B', three: 'A, B ו-C' },
  hebrew: { two: 'א וב', three: 'א, ב וג' },
};

/** `haw`'s date on the FormatJS path (it throws at intl-datetimeformat 7.5.2). */
export const HAW_DATE = '15 Ianuali 2026';

/**
 * S4's Tier 1 gaps in workerd 2026-08-15 and Chrome 153 (results.md "Step 3.3 (S4)"). Neither engine has a usable
 * number, date, relative time or list for any of the 22, so each loads all four there. Most are sets the engine
 * does not claim. `az`, `kk`, `pa` and `uz` it claims for number and date, which move with its default locale, and
 * for relative time, where it prints root's data; `kk` alone it claims for list, root's data again.
 */
export const TIER1_GAPS = ['az', 'ha', 'hy', 'ig', 'is', 'ka', 'kk', 'km', 'ky', 'lo', 'mk', 'mn', 'my', 'ne', 'or', 'pa', 'ps', 'si', 'sq', 'uz', 'yo', 'zu'];

/**
 * Time zones on the FormatJS date path (decisions.md PD-88). 22:00 UTC on 15 January 2026 is already 16 January in
 * `Asia/Yerevan`, which FormatJS's time-zone data holds, at +04:00 all year: an offset FormatJS formats without data,
 * so the named zone's render is checked against its offset's.
 */
export const LATE = Date.UTC(2026, 0, 15, 22);
export const ZONE_OPTIONS = { dateStyle: 'long', timeStyle: 'short' } as const;
export const HELD_ZONE = { zone: 'Asia/Yerevan', offset: '+04:00' } as const;
/**
 * Zones FormatJS cannot format with its golden time-zone data, with their offset at `LATE`: `Etc/GMT-4` fails its
 * constructor's name check, and `Europe/Kiev` resolves to `Europe/Kyiv`, which golden lacks. The engine knows both, so
 * they format split (`ZoneSplit`): the engine's wall time, written by FormatJS.
 */
export const SPLIT_ZONES = [
  ['Etc/GMT-4', '+04:00'],
  ['Europe/Kiev', '+02:00'],
] as const;
/** A name no zone database holds: neither FormatJS nor the engine formats it. */
export const UNKNOWN_ZONE = 'Mars/Olympus';
/** The IANA names of UTC, in any case, which FormatJS resolves to no zone or throws on: each formats as UTC. */
export const UTC_NAMES = ['Etc/UTC', 'Etc/GMT', 'GMT', 'Etc/UCT', 'Etc/Zulu', 'Etc/Universal', 'UCT', 'Zulu', 'Universal', 'etc/utc', 'ZULU'] as const;
/**
 * Two of the zones FormatJS resolves to `Africa/Abidjan`, which formats only with an entry for it: FormatJS's own from
 * intl-datetimeformat 7.9.0, the one `readTimeZoneData` adds before that.
 */
export const ABIDJAN_LINKS = ['Atlantic/Reykjavik', 'Africa/Accra'] as const;
/** The zone name `format` prints at `LATE`. */
export const zoneLabel = (format: Intl.DateTimeFormat): string | undefined =>
  format.formatToParts(LATE).find((part) => part.type === 'timeZoneName')?.value;
/** The refusal for `zone` on `code`'s date set, which formats through FormatJS. */
export const zoneRefusal = (code: string, zone: string): string =>
  `${code}: its date set formats through FormatJS, and neither FormatJS nor the engine knows the time zone "${zone}"`;

/**
 * Fraction operands on the `./react-native` path, one per state the entry's operand repair meets (FormatJS 6.3.15
 * composed 1.5 as `1.0.5` and dropped a trailing zero; 6.4.0 still rounds a compact or scientific count in standard
 * notation), as `[label, tag, n, options, rangeEnd]`, `rangeEnd` for `selectRange`, with the rule Node's ICU selects.
 * ICU's rule is asserted too, so a change in either shows.
 */
export const FRACTION_CASES: readonly (readonly [string, string, number, Intl.PluralRulesOptions, number | undefined, string])[] = [
  ['uz 1.5', 'uz', 1.5, {}, undefined, 'other'],
  // A numeric string, which FormatJS converts as a decimal.
  ['uz "1.5"', 'uz', '1.5' as unknown as number, {}, undefined, 'other'],
  ['da 0.5', 'da', 0.5, {}, undefined, 'one'],
  ['cy 2.5', 'cy', 2.5, {}, undefined, 'other'],
  ['da -0.5', 'da', -0.5, {}, undefined, 'one'],
  // Seven fraction digits, plain (`0.0.1000001`) and in the exponent form String gives below 1e-6 (`0.2.1e-7`).
  ['da 0.1000001, 10 fraction digits', 'da', 0.1000001, { maximumFractionDigits: 10 }, undefined, 'one'],
  ['hr 0.00000021, 10 fraction digits', 'hr', 2.1e-7, { maximumFractionDigits: 10 }, undefined, 'one'],
  // Compact and scientific notation round the mantissa: 1K is 1000, never FormatJS's 1001; 1.5E-3 carries e = -3. es,
  // not fr: fr's rules select one for it from FormatJS 6.4.0 (react-native-plural-fractions.integration.test.ts).
  ['en ordinal 1000.5 compact', 'en', 1000.5, { type: 'ordinal', notation: 'compact' } as Intl.PluralRulesOptions, undefined, 'other'],
  ['es 0.0015 scientific', 'es', 0.0015, { notation: 'scientific' } as Intl.PluralRulesOptions, undefined, 'many'],
  ['en ordinal 1.5', 'en', 1.5, { type: 'ordinal' }, undefined, 'other'],
  ['uz range 1 to 1.5', 'uz', 1, {}, 1.5, 'other'],
  // A trailing zero the digit options keep: ICU reads 1.10 (f = 10), where 1.1 (f = 1) would select one.
  ['hr 1.1, 2 fraction digits', 'hr', 1.1, { minimumFractionDigits: 2 }, undefined, 'other'],
  ['hr 1.1, 3 significant digits', 'hr', 1.1, { minimumSignificantDigits: 3, maximumSignificantDigits: 3 }, undefined, 'other'],
];

/** `selectRange`, which this TypeScript lib does not declare. */
export type RangeRules = Intl.PluralRules & { selectRange(start: number, end: number): string };

