/**
 * The date option sets a Worker keeps for a language whose date set formats through FormatJS (an add-on language).
 * `writeFormatData` prunes that language's workerd date data to the patterns these sets print, so a FormatJS
 * `DateTimeFormat` never parses the language's whole pattern table in a Worker (about 4 MiB per language, S6
 * diagnosis). An option set of another shape prints {@link keptFallback}'s kept set, which holds every field it asks
 * for; `catalogFor` outside production refuses it instead, so a product finds it before it ships.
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

/** Every field, in the language's own clock. */
const EVERY_FIELD = {
  era: 'short',
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  timeZoneName: 'short',
} as const;

/**
 * The kept option sets: the default (`{}`), the root-pattern probe, every date and time style alone and paired, each
 * time-bearing one with every clock; then weekday alone, and the groups of fields the 3.1.0 option sweep calls usual
 * (`test/format-data/option-sweep.ts`): year and month, month and day, a full date with and without weekday or era in
 * every month width, and the hour-and-minute clock with seconds, fractions, a day period, each zone name and each clock.
 * Then the shapes products write by hand (gco-devkit#854's review): a date with the time and month and day with the
 * time in every month width, a numeric date with and without a two-digit time, single fields and pairs; and the
 * widest sets {@link keptFallback} chooses from: every field, in the language's clock and in a 12-hour one (whose
 * day period every language prints), and every date field with a day period.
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
  ]),
  { year: 'numeric', month: '2-digit', day: '2-digit' },
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' },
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
  EVERY_FIELD,
  { ...EVERY_FIELD, hour12: true },
  { era: 'short', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', dayPeriod: 'long' },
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

/**
 * The fields `options` asks for, by `formatToParts` part type: each field option, each style's fields, year, month
 * and day where `Intl` adds them, and a day period for an hour on a 12-hour clock (`hour12`, `h11`, `h12`).
 * `test/format-data/kept-dates.integration.test.ts` checks each kept set prints these in every add-on language.
 */
export function dateFields(options: Intl.DateTimeFormatOptions | undefined): Set<string> {
  const asked = new Set<string>();
  for (const [key, value] of Object.entries(options ?? {})) {
    if (value === undefined) continue;
    const field = FIELDS[key];
    if (field !== undefined) asked.add(field);
    for (const styled of STYLE_FIELDS[key]?.[String(value)] ?? []) asked.add(styled);
  }
  if (![...asked].some((field) => DEFAULTS_OFF.has(field))) for (const field of DATE) asked.add(field);
  const twelve = options?.hour12 === true || options?.hourCycle === 'h11' || options?.hourCycle === 'h12';
  if (twelve && asked.has('hour')) asked.add('dayPeriod');
  return asked;
}

const CLAIMED = KEPT_DATE_OPTIONS.map((options) => ({ options, fields: dateFields(options) }));
const fallbacks = new Map<string, Intl.DateTimeFormatOptions>();

/** The option values each style prints a field in: a style shares the option's value (`medium` a short month). */
const STYLE_VALUES: Readonly<Record<string, readonly [string, Readonly<Record<string, readonly unknown[]>>]>> = {
  dateStyle: ['month', { full: ['long'], long: ['long'], medium: ['short', 'narrow'], short: ['numeric', '2-digit'] }],
  timeStyle: ['timeZoneName', { full: ['long', 'longGeneric', 'longOffset'], long: ['short', 'shortGeneric', 'shortOffset'] }],
};

/**
 * Of the kept sets holding every one of `asked`, the one with the fewest fields, then the most option values shared
 * with `options` (a style sharing the month width or zone name it prints), then the first.
 */
function narrowest(asked: ReadonlySet<string>, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions | undefined {
  const given = options as Record<string, unknown>;
  const shared = (kept: Intl.DateTimeFormatOptions): number =>
    Object.entries(kept).filter(([key, value]) => {
      if (given[key] === value) return true;
      const [option, values] = STYLE_VALUES[key] ?? ['', {}];
      return values[String(value)]?.includes(given[option]) === true;
    }).length;
  let best: { options: Intl.DateTimeFormatOptions; fields: Set<string>; shared: number } | undefined;
  for (const claimed of CLAIMED) {
    if (![...asked].every((field) => claimed.fields.has(field))) continue;
    const candidate = { ...claimed, shared: shared(claimed.options) };
    const fewer = best === undefined || candidate.fields.size < best.fields.size;
    if (fewer || (candidate.fields.size === best?.fields.size && candidate.shared > best.shared)) best = candidate;
  }
  return best?.options;
}

/**
 * What a Worker's add-on language prints for `options` outside `KEPT_DATE_OPTIONS` in production: the kept set with
 * the fewest fields among those holding every field `options` asks for ({@link dateFields}), ties going to the one
 * sharing most option values, then to the first; with `options`' zone, calendar and numbering system. It may add
 * fields, never drop one: every field set has one, since every field is kept together on a 12-hour clock. A set
 * mixing a style with a field is returned as it is, for FormatJS to refuse as `Intl` does.
 */
export function keptFallback(options: Intl.DateTimeFormatOptions | undefined): Intl.DateTimeFormatOptions {
  const given = options ?? {};
  const shape = dateShape(given);
  let kept = fallbacks.get(shape);
  if (kept === undefined) {
    const styled = given.dateStyle !== undefined || given.timeStyle !== undefined;
    if (styled && Object.keys(given).some((key) => FIELDS[key] !== undefined)) return given;
    kept = narrowest(dateFields(given), given) ?? { ...EVERY_FIELD, hour12: true };
    fallbacks.set(shape, kept);
  }
  return { ...Object.fromEntries(Object.entries(given).filter(([key]) => NOT_SHAPE.has(key))), ...kept };
}
