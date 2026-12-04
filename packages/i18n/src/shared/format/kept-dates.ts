/**
 * The date option sets a Worker keeps for a language whose date set formats through FormatJS (an add-on language).
 * `writeFormatData` prunes that language's workerd date data to the patterns these sets print, so a FormatJS
 * `DateTimeFormat` never parses the language's whole pattern table in a Worker (about 4 MiB per language). An option
 * set of another shape prints {@link keptFallback}'s kept set, which holds every field {@link dateFields} counts;
 * `catalogFor` outside production refuses it instead, so a product finds it before it ships.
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
/** A numeric date with a two-digit time: a timestamp. */
const TIMESTAMP = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' } as const;
const H24 = { hour12: false } as const;

/** The fields every widest set holds: a long date with its weekday, and a time with seconds. */
const WIDEST = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' } as const;
/** The options for the fields a set prints only when it asks for them: an era, fractions of a second, a zone name. */
const ASKED_ONLY = { era: 'short', fractionalSecondDigits: 3, timeZoneName: 'short' } as const;
/** Each combination of {@link ASKED_ONLY}'s options, none to all three. */
const ASKED_ONLY_SETS: readonly Intl.DateTimeFormatOptions[] = Object.entries(ASKED_ONLY).reduce<Intl.DateTimeFormatOptions[]>(
  (sets, [key, value]) => sets.flatMap((set) => [set, { ...set, [key]: value }]),
  [{}],
);

/**
 * The kept option sets: the default (`{}`), the root-pattern probe, every date and time style alone and paired, each
 * time-bearing one with every clock; then weekday alone, and the groups of fields the option sweep calls usual
 * (`test/format-data/option-sweep.ts`): year and month, month and day, a full date with and without weekday or era in
 * every month width, and the hour-and-minute clock with seconds, fractions, a day period, each zone name and each clock.
 * Then the shapes products write by hand: a date with the time and month and day with the time in every month width,
 * each in the language's clock and in a 24-hour one, a timestamp with and without seconds in both clocks, a date with a
 * 12-hour time, single fields and pairs, and a time and a date with a time with a day period. Then a long date with its
 * weekday and a day period. Last, the widest sets {@link keptFallback} chooses from: a long date with its weekday and a
 * time with seconds, with each combination of era, fractions of a second and zone name, in the language's clock, a
 * 12-hour one and a 24-hour one; those without a zone name on the language's clock and the 24-hour one also with a day
 * period (the 12-hour clock prints its own).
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
  ...MONTHS.flatMap((month) => [
    { year: 'numeric', month, day: 'numeric', ...CLOCK },
    { month, day: 'numeric', ...CLOCK },
  ]).flatMap((dated) => [dated, { ...dated, ...H24 }]),
  { year: 'numeric', month: '2-digit', day: '2-digit' },
  ...[{}, { second: '2-digit' }].flatMap((extra) => [{}, H24].map((clock) => ({ ...TIMESTAMP, ...extra, ...clock }))),
  { year: 'numeric', month: 'short', day: 'numeric', ...CLOCK, hour12: true },
  { year: 'numeric', month: 'numeric', day: 'numeric', ...CLOCK, hour12: true },
  { year: 'numeric', month: 'short', day: 'numeric', ...CLOCK, second: '2-digit' },
  { year: '2-digit', month: 'short' },
  { year: 'numeric' },
  { month: 'long' },
  { month: 'short' },
  { day: 'numeric' },
  { weekday: 'short', day: 'numeric' },
  { weekday: 'long', month: 'long', day: 'numeric' },
  { hour: 'numeric' },
  { hour: 'numeric', minute: 'numeric' },
  { hour: '2-digit', minute: '2-digit' },
  { ...CLOCK, second: '2-digit', dayPeriod: 'long' },
  { year: 'numeric', month: 'long', day: 'numeric', ...CLOCK, dayPeriod: 'long' },
  { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', dayPeriod: 'long' },
  ...ASKED_ONLY_SETS.flatMap((asked) =>
    [{}, { hour12: true }, H24].flatMap((clock) => {
      const widest = { ...WIDEST, ...asked, ...clock };
      return asked.timeZoneName === undefined && clock.hour12 !== true ? [widest, { ...widest, dayPeriod: 'long' }] : [widest];
    }),
  ),
] as readonly Intl.DateTimeFormatOptions[];

/** Options that choose no pattern: they apply to whichever pattern the others choose. */
const NOT_SHAPE = new Set(['timeZone', 'calendar', 'numberingSystem', 'localeMatcher']);

/** The options that choose a pattern, in a fixed order: two option sets of one shape give one string. */
function dateShape(options: Intl.DateTimeFormatOptions | undefined): string {
  const entries = Object.entries(options ?? {}).filter(([key, value]) => value !== undefined && !NOT_SHAPE.has(key));
  return JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1))));
}

const KEPT_SHAPES = new Set(KEPT_DATE_OPTIONS.map(dateShape));

/** Whether `options` is one of {@link KEPT_DATE_OPTIONS}, whatever its zone, calendar or numbering system. */
export const isKeptDateShape = (options: Intl.DateTimeFormatOptions | undefined): boolean => KEPT_SHAPES.has(dateShape(options));

/** Each option that asks for a field, by the part type `formatToParts` gives it. */
const FIELDS: Readonly<Record<string, string>> = {
  era: 'era',
  weekday: 'weekday',
  year: 'year',
  month: 'month',
  day: 'day',
  dayPeriod: 'dayPeriod',
  hour: 'hour',
  minute: 'minute',
  second: 'second',
  fractionalSecondDigits: 'fractionalSecond',
  timeZoneName: 'timeZoneName',
};
const DATE = ['year', 'month', 'day'];
const STYLE_FIELDS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  dateStyle: { full: ['weekday', ...DATE], long: DATE, medium: DATE, short: DATE },
  timeStyle: {
    full: ['hour', 'minute', 'second', 'timeZoneName'],
    long: ['hour', 'minute', 'second', 'timeZoneName'],
    medium: ['hour', 'minute', 'second'],
    short: ['hour', 'minute'],
  },
};
/** The fields that keep `Intl` from adding year, month and day to an option set (ECMA-402 `ToDateTimeOptions`). */
const DEFAULTS_OFF = new Set(['weekday', 'year', 'month', 'day', 'dayPeriod', 'hour', 'minute', 'second', 'fractionalSecond']);
/** Whether `Intl` adds year, month and day to `options`: it asks for none of them, no time and no style. */
const takesDefaults = (options: Intl.DateTimeFormatOptions): boolean =>
  options.dateStyle === undefined &&
  options.timeStyle === undefined &&
  !Object.entries(options).some(([key, value]) => value !== undefined && DEFAULTS_OFF.has(FIELDS[key] ?? ''));

/**
 * The clock `options` prints an hour on: the language's own (`own`), `hour12` (the language's 12-hour cycle), `h11`,
 * `h12`, or `h23` for any 24-hour one (`hour12: false`, `h23`, `h24`). `hour12` wins over `hourCycle`, as in `Intl`.
 */
export function clockOf(options: Intl.DateTimeFormatOptions | undefined): string {
  if (options?.hour12 !== undefined) return options.hour12 ? 'hour12' : 'h23';
  if (options?.hourCycle === 'h24') return 'h23';
  return options?.hourCycle ?? 'own';
}
const TWELVE = new Set(['hour12', 'h11', 'h12']);

/**
 * The fields `options` asks for, by `formatToParts` part type: each field option, each style's fields, and year, month
 * and day where `Intl` adds them, without a day period asked, at any width, beside a zone name and another field, and
 * then with the clock's day period for an hour on a 12-hour clock (`hour12`, `h11`, `h12`).
 * `test/format-data/kept-dates.integration.test.ts` checks each kept set prints these in every add-on language.
 */
export function dateFields(options: Intl.DateTimeFormatOptions | undefined): Set<string> {
  const given = options ?? {};
  const asked = new Set<string>();
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined) continue;
    const field = FIELDS[key];
    if (field !== undefined) asked.add(field);
    for (const styled of STYLE_FIELDS[key]?.[String(value)] ?? []) asked.add(styled);
  }
  if (takesDefaults(given)) for (const field of DATE) asked.add(field);
  if (asked.has('timeZoneName') && asked.size > 2) asked.delete('dayPeriod');
  if (TWELVE.has(clockOf(given)) && asked.has('hour')) asked.add('dayPeriod');
  return asked;
}

/**
 * Whether a kept set prints its day period on every clock: it asks for no hour, or its hour is on a 12-hour clock. A
 * day period beside an hour on the language's own clock prints only where that clock is 12-hour.
 */
const everyClock = (fields: ReadonlySet<string>, clock: string): boolean => fields.has('dayPeriod') && (!fields.has('hour') || TWELVE.has(clock));
const CLAIMED = KEPT_DATE_OPTIONS.map((options) => {
  const fields = dateFields(options);
  const clock = clockOf(options);
  return { options, fields, clock, everyClock: everyClock(fields, clock) };
});
const fallbacks = new Map<string, Intl.DateTimeFormatOptions>();

/** The option values each style prints a field in: a style shares the option's value (`medium` a short month). */
const STYLE_VALUES: Readonly<Record<string, readonly [string, Readonly<Record<string, readonly unknown[]>>]>> = {
  dateStyle: ['month', { full: ['long'], long: ['long'], medium: ['short', 'narrow'], short: ['numeric', '2-digit'] }],
  timeStyle: ['timeZoneName', { full: ['long', 'longGeneric', 'longOffset'], long: ['short', 'shortGeneric', 'shortOffset'] }],
};

/** Whether `options` prints a four-digit year in every language: `year: 'numeric'`, `Intl`'s default, or a date style but `short`. */
const numericYear = (options: Intl.DateTimeFormatOptions): boolean =>
  options.year === 'numeric' || takesDefaults(options) || ['full', 'long', 'medium'].includes(options.dateStyle ?? '');

/** The widths a field in words prints in, narrowest first. */
const WIDTHS = ['narrow', 'short', 'long'];
/**
 * The fields a date style prints in words, with their width: the `full` style's weekday and month and the `long`
 * style's month. `ak` prints the `full` style's weekday short, and `wo` its month.
 */
const STYLE_WIDTHS: Readonly<Record<string, Readonly<Record<string, string>>>> = { weekday: { full: 'long' }, month: { full: 'long', long: 'long' } };
/** The fields that print in words, each in the width its option asks for. */
const TEXT_FIELDS = ['weekday', 'month', 'era', 'dayPeriod'] as const;

/** The width `options` prints `field` in words, as an index into {@link WIDTHS}; -1 when it prints it as a number or not. */
function widthOf(options: Intl.DateTimeFormatOptions, field: (typeof TEXT_FIELDS)[number]): number {
  return WIDTHS.indexOf(String(options[field] ?? STYLE_WIDTHS[field]?.[options.dateStyle ?? '']));
}

/**
 * How many of the forms `options` asks for `kept` loses: a numeric year printed as two digits, and each field asked in
 * words (weekday, month, era, day period) printed narrower or as a number. A `medium` date style prints a numeric
 * month in some languages, and `short` a two-digit year.
 */
function formsLost(kept: Intl.DateTimeFormatOptions, options: Intl.DateTimeFormatOptions, asked: ReadonlySet<string>): number {
  const year = numericYear(options) && !numericYear(kept) ? 1 : 0;
  return year + TEXT_FIELDS.filter((field) => asked.has(field) && widthOf(kept, field) < widthOf(options, field)).length;
}

/**
 * Of the kept sets holding every one of `asked`, the one keeping the clock asked for (its hour's, the language's own
 * when it asks for no hour): the same `hour12` or `hourCycle`, any 24-hour one for a 24-hour clock, then any 12-hour one
 * for a 12-hour clock. Then the one losing fewest of the forms asked for ({@link formsLost}: a four-digit year, and
 * each field in words in its width), then the one with the fewest fields, then the most option values shared with
 * `options` (a style sharing the month width or zone name it prints), then the first.
 */
function narrowest(asked: ReadonlySet<string>, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions | undefined {
  const given = options as Record<string, unknown>;
  const clock = asked.has('hour') ? clockOf(options) : 'own';
  const shared = (kept: Intl.DateTimeFormatOptions): number =>
    Object.entries(kept).filter(([key, value]) => {
      if (given[key] === value) return true;
      const [option, values] = STYLE_VALUES[key] ?? ['', {}];
      return values[String(value)]?.includes(given[option]) === true;
    }).length;
  const rank = (claimed: (typeof CLAIMED)[number]): number[] => [
    claimed.clock === clock ? 2 : TWELVE.has(claimed.clock) && TWELVE.has(clock) ? 1 : 0,
    -formsLost(claimed.options, options, asked),
    -claimed.fields.size,
    shared(claimed.options),
  ];
  let best: { options: Intl.DateTimeFormatOptions; rank: number[] } | undefined;
  for (const claimed of CLAIMED) {
    if (![...asked].every((field) => claimed.fields.has(field))) continue;
    // A day period asked without an hour needs a set that prints one on every clock.
    if (asked.has('dayPeriod') && !asked.has('hour') && !claimed.everyClock) continue;
    const candidate = { options: claimed.options, rank: rank(claimed) };
    if (best === undefined || before(candidate.rank, best.rank)) best = candidate;
  }
  return best?.options;
}

/** Whether rank `a` comes before rank `b`: the first criterion they differ on is higher in `a`. */
function before(a: readonly number[], b: readonly number[]): boolean {
  const index = a.findIndex((value, at) => value !== b[at]);
  return index !== -1 && (a[index] ?? 0) > (b[index] ?? 0);
}

/**
 * What a Worker's add-on language prints for `options` outside `KEPT_DATE_OPTIONS` in production: of the kept sets
 * holding every field {@link dateFields} counts in `options`, the one keeping the clock, then the most of the forms
 * asked for (a four-digit year, each field in words in its width), then with the fewest fields, then sharing most
 * option values, then the first ({@link narrowest}); with `options`' zone, calendar and numbering system. It may add
 * fields, but no era, fractions of a second or zone name not asked for, nor a day period not asked for beside an hour
 * on a 24-hour or the language's own clock; it drops no field `dateFields` counts, and keeps the clock, but a 12-hour
 * one for `h11` or `h12` beside an era or fractions of a second and for a day period asked with no hour where no kept
 * set without an hour holds the rest. A day period asked with no hour takes only a kept set printing one on every
 * clock: one asking for no hour, or for an hour on a 12-hour clock. The widest
 * kept sets hold each combination of those three on the language's clock, a 12-hour one and a 24-hour one, those
 * without a zone name on the language's and the 24-hour clock also with a day period, so the fewest fields leaves out
 * the ones not asked for.
 * A set mixing a style with a field is returned as it is, for FormatJS to refuse as `Intl` does.
 */
export function keptFallback(options: Intl.DateTimeFormatOptions | undefined): Intl.DateTimeFormatOptions {
  const given = options ?? {};
  const shape = dateShape(given);
  let kept = fallbacks.get(shape);
  if (kept === undefined) {
    const styled = given.dateStyle !== undefined || given.timeStyle !== undefined;
    if (styled && Object.keys(given).some((key) => FIELDS[key] !== undefined)) return given;
    // Never undefined: the widest sets on the 12-hour clock hold every field with each combination of the asked-only ones.
    kept = narrowest(dateFields(given), given) ?? { ...WIDEST, ...ASKED_ONLY, hour12: true };
    fallbacks.set(shape, kept);
  }
  return { ...Object.fromEntries(Object.entries(given).filter(([key]) => NOT_SHAPE.has(key))), ...kept };
}
