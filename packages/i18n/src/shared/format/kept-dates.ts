/**
 * The date option sets a Worker keeps for a language whose date set formats through FormatJS (an add-on language).
 * `writeFormatData` prunes that language's workerd date data to the patterns these sets print, so a FormatJS
 * `DateTimeFormat` never parses the language's whole pattern table in a Worker (about 4 MiB per language, S6
 * diagnosis). An option set of another shape prints the nearest kept pattern; `catalogFor` outside production refuses
 * it instead, so a product finds it before it ships.
 */

const STYLES = ['full', 'long', 'medium', 'short'] as const;
/** Each way to set the clock: the language's own, then each hour12 and hourCycle. */
const CLOCKS: readonly Intl.DateTimeFormatOptions[] = [
  {},
  { hour12: true },
  { hour12: false },
  { hourCycle: 'h11' },
  { hourCycle: 'h12' },
  { hourCycle: 'h23' },
  { hourCycle: 'h24' },
];
const MONTHS = ['numeric', '2-digit', 'long', 'short', 'narrow'] as const;
const ZONE_NAMES = ['short', 'long', 'shortOffset', 'longOffset', 'shortGeneric', 'longGeneric'] as const;
const CLOCK = { hour: 'numeric', minute: '2-digit' } as const;

/**
 * The kept option sets: the default (`{}`), the root-pattern probe, every date and time style alone and paired, each
 * time-bearing one with every clock; then weekday alone, and the groups of fields the 3.1.0 option sweep calls usual
 * (`test/format-data/option-sweep.ts`): year and month, month and day, a full date with and without weekday or era in
 * every month width, and the hour-and-minute clock with seconds, fractions, a day period, each zone name and each clock.
 */
export const KEPT_DATE_OPTIONS: readonly Intl.DateTimeFormatOptions[] = [
  {},
  { year: 'numeric', month: 'long', day: 'numeric' },
  ...STYLES.map((dateStyle) => ({ dateStyle })),
  ...STYLES.flatMap((timeStyle) => CLOCKS.map((clock) => ({ timeStyle, ...clock }))),
  ...STYLES.flatMap((dateStyle) => STYLES.flatMap((timeStyle) => CLOCKS.map((clock) => ({ dateStyle, timeStyle, ...clock })))),
  { weekday: 'long' },
  { weekday: 'short' },
  ...MONTHS.flatMap((month) => [
    { year: 'numeric', month },
    { month, day: 'numeric' },
    { year: 'numeric', month, day: 'numeric' },
    { weekday: 'long', year: 'numeric', month, day: 'numeric' },
    { weekday: 'short', month, day: 'numeric', ...CLOCK },
    { era: 'short', year: 'numeric', month, day: 'numeric' },
  ]),
  ...[
    {},
    { second: '2-digit' },
    { second: '2-digit', fractionalSecondDigits: 3 },
    { dayPeriod: 'long' },
    ...ZONE_NAMES.map((timeZoneName) => ({ timeZoneName })),
    ...CLOCKS.slice(1),
  ].map((extra) => ({ ...CLOCK, ...extra })),
] as readonly Intl.DateTimeFormatOptions[];

/** Options that choose no pattern: they apply to whichever pattern the others choose. */
const NOT_SHAPE = new Set(['timeZone', 'calendar', 'numberingSystem', 'localeMatcher']);

/** The options that choose a pattern, in a fixed order: two option sets of one shape give one string. */
export function dateShape(options: Intl.DateTimeFormatOptions | undefined): string {
  const entries = Object.entries(options ?? {}).filter(([key, value]) => value !== undefined && !NOT_SHAPE.has(key));
  return JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1))));
}

const KEPT_SHAPES = new Set(KEPT_DATE_OPTIONS.map(dateShape));

/** Whether `options` is one of {@link KEPT_DATE_OPTIONS}, whatever its zone, calendar or numbering system. */
export const isKeptDateShape = (options: Intl.DateTimeFormatOptions | undefined): boolean => KEPT_SHAPES.has(dateShape(options));
