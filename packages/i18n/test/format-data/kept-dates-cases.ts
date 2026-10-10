/**
 * The cases `kept-dates.integration.test.ts` formats twice, once in the test and once in its reference process
 * (`kept-dates-reference-child.ts`), which imports this file as Node runs it: no import, types only.
 *
 * The zones and instants are round 3's (gco-devkit#854): UTC, two zones without daylight saving (one at a 45-minute
 * offset) and four with it (one at a half-hour offset, one moving by half an hour), at five instants across 2026 and,
 * in a zone with daylight saving, around each of its two transitions. The test formats every language in a narrow
 * slice of them (`wide` false); the change's evidence formatted every language in all of them (`wide` true).
 */

/** Five instants across 2026, from New Year's Eve 17:00 UTC to the last second of the year. */
const GENERAL = [1767200400000, 1767225600000, 1772323200000, 1781526896789, 1798761599000];
/** Each zone's 2026 transitions. */
const TRANSITIONS: Record<string, readonly number[]> = {
  UTC: [],
  'Asia/Bangkok': [],
  'Europe/Berlin': [1774746000000, 1792890000000],
  'America/New_York': [1772953200000, 1793512800000],
  'America/St_Johns': [1772947800000, 1793507400000],
  'Asia/Kathmandu': [],
  'Australia/Lord_Howe': [1775314800000, 1791041400000],
};
export const ZONES = Object.keys(TRANSITIONS);
const MINUTE = 60_000;
/** Around a transition: 90 and 30 minutes before, the millisecond before, the instant, then 15, 30 and 90 minutes after. */
const AROUND = [-90 * MINUTE, -30 * MINUTE, -1, 0, 15 * MINUTE, 30 * MINUTE, 90 * MINUTE];
const instantsOf = (zone: string): number[] => [...GENERAL, ...(TRANSITIONS[zone] ?? []).flatMap((at) => AROUND.map((d) => at + d))];

export interface KeptCase {
  readonly code: string;
  readonly options: Intl.DateTimeFormatOptions;
  readonly zone: string;
  readonly at: number;
  /** A range's end, for `formatRange`. */
  readonly end?: number;
}

/** Two ranges' option sets: a date with a time, and a time with its zone. */
const RANGES: Intl.DateTimeFormatOptions[] = [
  { dateStyle: 'medium', timeStyle: 'short' },
  { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
];

/** The narrow slice's instants, in UTC: New Year's Eve 17:00 UTC and midsummer. */
const NARROW_UTC = [GENERAL[0] ?? 0, GENERAL[3] ?? 0];

/**
 * Every language in `codes` with every option set in `kept`. Narrow: in UTC at two instants. Wide: in UTC at each
 * general instant, and in each other zone at midsummer. Each language in `deep` also at every instant in every zone,
 * and in a range across each transition.
 */
export function keptCases(codes: readonly string[], kept: readonly Intl.DateTimeFormatOptions[], deep: readonly string[], wide = false): KeptCase[] {
  const midsummer = GENERAL[3] ?? 0;
  const utc = wide ? GENERAL : NARROW_UTC;
  const others = wide ? ZONES.slice(1) : [];
  const everyLanguage = (zone: string, at: number): boolean => (zone === 'UTC' ? utc.includes(at) : at === midsummer && others.includes(zone));
  return codes.flatMap((code) => [
    ...kept.flatMap((options) => [
      ...utc.map((at) => ({ code, options, zone: 'UTC', at })),
      ...others.map((zone) => ({ code, options, zone, at: midsummer })),
      ...(deep.includes(code) ? ZONES.flatMap((zone) => instantsOf(zone).filter((at) => !everyLanguage(zone, at)).map((at) => ({ code, options, zone, at }))) : []),
    ]),
    ...(deep.includes(code)
      ? RANGES.flatMap((options) => ZONES.flatMap((zone) => (TRANSITIONS[zone] ?? []).map((at) => ({ code, options, zone, at: at - 30 * MINUTE, end: at + 30 * MINUTE }))))
      : []),
  ]);
}

/** Where a zone's name was printed outside UTC: the two printings compare without it. */
export const LABEL = '⟨zone⟩';

/** What `format` prints for `c`, each zone name outside UTC as {@link LABEL}. */
export function printed(format: Intl.DateTimeFormat, c: KeptCase): { text: string; labels: string[] } {
  const parts: { type: string; value: string }[] = c.end === undefined ? format.formatToParts(c.at) : format.formatRangeToParts(c.at, c.end);
  const labels = parts.filter((part) => part.type === 'timeZoneName').map((part) => part.value);
  const text = parts.map((part) => (part.type === 'timeZoneName' && c.zone !== 'UTC' ? LABEL : part.value)).join('');
  return { text, labels };
}

/**
 * The 80 shapes gco-devkit#854's reviews printed in every add-on language: 16 hand-written shapes, then 24-hour and
 * 12-hour clocks on dates with a time, timestamps, shapes asking for each field, a day period and a style with a clock,
 * then each `hour12` and `hourCycle` on dates with a time, times and timestamps, and a weekday with a time.
 * `kept-dates.integration.test.ts` compares each with 3.1.0's printing.
 */
export const REVIEW_SHAPES: readonly Intl.DateTimeFormatOptions[] = [
  { month: 'long' },
  { month: 'short' },
  { year: 'numeric' },
  { day: 'numeric' },
  { hour: '2-digit', minute: '2-digit' },
  { hour: 'numeric', minute: 'numeric' },
  { hour: 'numeric' },
  { weekday: 'short', day: 'numeric' },
  { weekday: 'long', month: 'long', day: 'numeric' },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' },
  { year: 'numeric', month: '2-digit', day: '2-digit' },
  { year: '2-digit', month: 'short' },
  { hour: 'numeric', minute: '2-digit', second: '2-digit' },
  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false },
  { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false },
  { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false },
  { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true },
  { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' },
  { hour: 'numeric', minute: '2-digit', second: '2-digit', dayPeriod: 'short' },
  { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' },
  { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' },
  { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
  { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { weekday: 'long', hour: 'numeric', minute: '2-digit' },
  { weekday: 'narrow', year: '2-digit', month: 'narrow', day: '2-digit' },
  { era: 'long', year: 'numeric' },
  { month: 'narrow' },
  { minute: '2-digit' },
  { second: '2-digit' },
  { fractionalSecondDigits: 2 },
  { timeZoneName: 'long' },
  { dateStyle: 'medium', hourCycle: 'h23' },
  { dayPeriod: 'narrow' },
  { hour: 'numeric', dayPeriod: 'short' },
  { weekday: 'long', dayPeriod: 'long' },
  { era: 'short', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, dayPeriod: 'long', timeZoneName: 'long' },
  { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', dayPeriod: 'long' },
  { month: '2-digit', day: '2-digit' },
  { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { month: 'short', year: 'numeric' },
  { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h12' },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h11' },
  { hour: 'numeric', minute: '2-digit', second: '2-digit', hourCycle: 'h11' },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h24' },
  { hour: 'numeric', hourCycle: 'h11' },
  { hour: 'numeric', hourCycle: 'h12' },
  { hour: 'numeric', hour12: true },
  { hour: '2-digit', minute: '2-digit', second: '2-digit' },
  { hour: '2-digit', minute: '2-digit', hour12: true },
  { weekday: 'short', month: 'short', day: 'numeric' },
  { year: 'numeric', month: '2-digit' },
  { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: false },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
  { era: 'short', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h12' },
  { hour: 'numeric', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h11' },
  { weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true },
  { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', hour12: true },
  { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', hour12: false },
  { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' },
  { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false },
  { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
  { hour: 'numeric', minute: '2-digit', hourCycle: 'h24' },
  { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h24' },
  { hour: 'numeric', minute: '2-digit', dayPeriod: 'short', hour12: false },
  { weekday: 'short', hour: 'numeric', minute: '2-digit' },
  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h12' },
  { hour: 'numeric', minute: '2-digit', second: '2-digit', hourCycle: 'h12', timeZoneName: 'short' },
];

/** Each language in `codes` with each option set in `shapes`, in UTC at the narrow slice's two instants. */
export const shapeCases = (codes: readonly string[], shapes: readonly Intl.DateTimeFormatOptions[]): KeptCase[] =>
  codes.flatMap((code) => shapes.flatMap((options) => NARROW_UTC.map((at) => ({ code, options, zone: 'UTC', at }))));

/** What `format` prints for `c`, part by part: each part's type and value, literals left out. */
export const partsPrinted = (format: Intl.DateTimeFormat, c: KeptCase): [string, string][] =>
  format
    .formatToParts(c.at)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, part.value]);

/** The fields `format` prints for `c`: its parts' types, literals left out, each once, sorted. */
export const fieldsPrinted = (format: Intl.DateTimeFormat, c: KeptCase): string[] => [...new Set(partsPrinted(format, c).map(([type]) => type))].sort();
