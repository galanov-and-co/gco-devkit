/**
 * Date and time formatting.
 *
 * The locale is the second parameter and it is required — a wrapper that could
 * fall back to the runtime's ambient locale would produce different output in a
 * Worker, in a build step and on a phone, and none of those differences show up
 * in a test that runs in only one of them.
 */

import { resolveFormatLocale } from '../../registry/format-locale.js';
import { DATE_CALENDAR_LOCALES, DATE_CALENDAR_REGIONS, DATE_CALENDARS } from '../../registry/format.generated.js';
import { I18nError } from '../errors.js';
import { formatJsFor, keepsDates, refusesUnkeptDates, withoutUnicodeKeys } from '../format-data.js';
import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';
import { isKeptDateShape, keptFallback } from './kept-dates.js';
import { keptHermesDateTimeFormat } from './kept-hermes.js';

/**
 * FormatJS's `DateTimeFormat`: its zone data is a static map, holding only {@link STATIC_ZONE}'s zones (8.2.2; none
 * on 8.2.0 and 8.2.1) until time-zone data is added.
 */
type FormatJsDateTimeFormat = typeof Intl.DateTimeFormat & { tzData?: Record<string, unknown> };

/** The `Etc/GMT±N` zones FormatJS 8.2.2's `tzData` holds before any time-zone data is added: no data loaded. */
const STATIC_ZONE = /^Etc\/GMT[+-]\d{1,2}$/u;

/** The IANA names of UTC, any case, which FormatJS resolves to no zone or throws on: formatted as `UTC`. */
export const UTC_ALIAS = /^(etc\/)?(utc|gmt|uct|zulu|universal)$/i;
const OFFSET = /^[+-]\d/;

/** An instant's wall-clock time in a zone, as the epoch of that time in UTC, and the zone's offset label then. */
interface Wall {
  readonly at: number;
  readonly label: string;
}

/** An offset in seconds as `shortOffset` prints it in `en-US`: `GMT+0`, `GMT+7`, `GMT-3:30`, `GMT-0:16:08`. */
function offsetLabel(seconds: number): string {
  const size = Math.abs(seconds);
  const [hours, minutes, rest] = [Math.floor(size / 3600), Math.floor((size % 3600) / 60), size % 60];
  const pad = (n: number): string => String(n).padStart(2, '0');
  const tail = rest !== 0 ? `:${pad(minutes)}:${pad(rest)}` : minutes !== 0 ? `:${pad(minutes)}` : '';
  return `GMT${seconds < 0 ? '-' : '+'}${String(hours)}${tail}`;
}

/**
 * A FormatJS formatter for a zone FormatJS holds no data for: the engine's own `Intl` (`Clock`: on React Native the
 * kept Hermes class, since the global is FormatJS's there) gives the zone's wall-clock time, which FormatJS formats as
 * UTC, and the zone's offset at that time, labelled as `shortOffset` labels it (`offsetLabel`), replaces each zone
 * name FormatJS prints. A Worker never loads FormatJS's time-zone data, so every zone but UTC and an offset formats
 * this way there.
 */
class ZoneSplit implements Intl.DateTimeFormat {
  private readonly clock: Intl.DateTimeFormat;

  constructor(
    private readonly utc: Intl.DateTimeFormat,
    zone: string,
    Clock: typeof Intl.DateTimeFormat,
  ) {
    this.clock = new Clock('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      era: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  }

  /**
   * The zone's wall-clock time at `date`, and its offset label from the wall time's distance to UTC, as the engine's
   * `shortOffset` prints it. The label is not read from the engine's parts: Hermes on iOS splits `GMT+7` into a
   * `timeZoneName`, a `literal` and a `minute` part.
   */
  private wall(date: Date | number | bigint | undefined): Wall {
    const at = date === undefined ? Date.now() : Number(date);
    const parts = this.clock.formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
    const wall = new Date(0);
    const year = part('year');
    wall.setUTCFullYear(parts.find((p) => p.type === 'era')?.value === 'BC' ? 1 - year : year, part('month') - 1, part('day'));
    wall.setUTCHours(part('hour'), part('minute'), part('second'), ((at % 1000) + 1000) % 1000);
    return { at: wall.getTime(), label: offsetLabel(Math.round((wall.getTime() - at) / 1000)) };
  }

  readonly format = (date?: Date | number): string => this.formatToParts(date).map(({ value }) => value).join('');

  formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] {
    const { at, label } = this.wall(date);
    return this.utc.formatToParts(at).map((part) => (part.type === 'timeZoneName' ? { ...part, value: label } : part));
  }

  formatRange(startDate: Date | number | bigint, endDate: Date | number | bigint): string {
    return this.formatRangeToParts(startDate, endDate).map(({ value }) => value).join('');
  }

  formatRangeToParts(startDate: Date | number | bigint, endDate: Date | number | bigint): Intl.DateTimeRangeFormatPart[] {
    const [start, end] = [this.wall(startDate), this.wall(endDate)];
    return this.utc
      .formatRangeToParts(start.at, end.at)
      .map((part) => (part.type === 'timeZoneName' ? { ...part, value: part.source === 'endRange' ? end.label : start.label } : part));
  }

  resolvedOptions(): Intl.ResolvedDateTimeFormatOptions {
    return { ...this.utc.resolvedOptions(), timeZone: this.clock.resolvedOptions().timeZone };
  }
}

/** A range's parts from its two ends' `formatToParts`: one end's alone, all `shared`, where the two print the same. */
class RangeFromParts implements Intl.DateTimeFormat {
  constructor(private readonly inner: Intl.DateTimeFormat) {}

  readonly format = (date?: Date | number): string => this.inner.format(date);

  formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] {
    return this.inner.formatToParts(date);
  }

  formatRange(startDate: Date | number | bigint, endDate: Date | number | bigint): string {
    return this.formatRangeToParts(startDate, endDate).map(({ value }) => value).join('');
  }

  formatRangeToParts(startDate: Date | number | bigint, endDate: Date | number | bigint): Intl.DateTimeRangeFormatPart[] {
    const start = this.inner.formatToParts(Number(startDate));
    const end = this.inner.formatToParts(Number(endDate));
    const text = (parts: Intl.DateTimeFormatPart[]): string => parts.map(({ value }) => value).join('');
    if (text(start) === text(end)) return start.map((part) => ({ ...part, source: 'shared' }));
    return [
      ...start.map((part) => ({ ...part, source: 'startRange' as const })),
      { type: 'literal', value: ' – ', source: 'shared' },
      ...end.map((part) => ({ ...part, source: 'endRange' as const })),
    ];
  }

  resolvedOptions(): Intl.ResolvedDateTimeFormatOptions {
    return this.inner.resolvedOptions();
  }
}

/**
 * The calendar `DATE_CALENDARS` names for a date locale, as an engine's own `Intl` (web, Node) resolves the tag: its
 * own entry; else, for a tag of a language there, its region's first calendar (`DATE_CALENDAR_REGIONS`) where CLDR has
 * the tag as a regional locale (`DATE_CALENDAR_LOCALES`: `fa-AF` the Persian, `ps-PK` none), and its language's
 * otherwise (`th-IR` the Buddhist, `fa-US` the Persian). A `-u-` key (`en-u-nu-mtei`) is no part of the key.
 */
function factCalendar(locale: string): string | undefined {
  const bare = withoutUnicodeKeys(locale);
  if (Object.hasOwn(DATE_CALENDARS, bare)) return DATE_CALENDARS[bare];
  const [language = '', second = ''] = bare.split('-');
  if (!Object.hasOwn(DATE_CALENDARS, language)) return undefined;
  const region = second.toUpperCase();
  if (!DATE_CALENDAR_LOCALES.includes(`${language}-${region}`)) return DATE_CALENDARS[language];
  return Object.hasOwn(DATE_CALENDAR_REGIONS, region) ? DATE_CALENDAR_REGIONS[region] : undefined;
}

/**
 * `locale` with `calendar` as its `-u-ca-` key, merged into a `-u-` extension it carries (`th-u-ca-buddhist-nu-thai`).
 * Exported for its unit test: no date locale of `DATE_CALENDARS` carries a `-u-` key today, and a `LocaleTag` never does.
 */
export function calendarTag(locale: string, calendar: string): string {
  const bare = withoutUnicodeKeys(locale);
  const keys = locale.slice(bare.length).replace(/^-u/iu, '').replace(/-ca(?=-|$)(?:-[0-9a-z]{3,8})*/iu, '');
  return `${bare}-u-ca-${calendar}${keys}`;
}

/** Whether `Hermes` rejects `zone` (a device's tzdata older than the zone), asked with the zone alone. */
function rejectsZone(Hermes: typeof Intl.DateTimeFormat, zone: string): boolean {
  try {
    new Hermes(undefined, { timeZone: zone });
    return false;
  } catch (error) {
    if (error instanceof RangeError) return true;
    throw error;
  }
}

/**
 * On React Native, the kept Hermes class for a date locale whose calendar FormatJS cannot print, with the calendar as
 * a `-u-ca-` tag (the caller's own `calendar` in place of the fact's, the option removed: Android's API 24 misreads
 * it). `undefined` where FormatJS's route formats: a locale outside the fact, one Hermes does not claim, and a zone
 * that Hermes rejects, which takes FormatJS's route with the zone as given, as before. Any other option Hermes
 * rejects throws its error.
 */
function onHermes(Hermes: typeof Intl.DateTimeFormat, locale: string, given: Intl.DateTimeFormatOptions | undefined): Intl.DateTimeFormat | undefined {
  const fact = factCalendar(locale);
  if (fact === undefined || Hermes.supportedLocalesOf(withoutUnicodeKeys(locale)).length === 0) return undefined;
  if (given?.timeZone !== undefined && rejectsZone(Hermes, given.timeZone)) return undefined;
  const { calendar = fact, ...options } = given ?? {};
  const format = new Hermes(calendarTag(locale, calendar), options);
  return typeof format.formatRange === 'function' && typeof format.formatRangeToParts === 'function' ? format : new RangeFromParts(format);
}

/**
 * On the FormatJS path, a zone FormatJS formats itself is UTC or a name of it, an offset, or one its loaded time-zone
 * data holds; any other is split (`ZoneSplit`), and every named zone while no data is loaded, 8.2.2's static
 * `Etc/GMT±N` zones among them. Where the language's data is kept to `KEPT_DATE_OPTIONS`, another
 * option set formats as `keptFallback`'s kept set.
 */
const cachedDateTimeFormat = memoizeFormatter((tag, given: Intl.DateTimeFormatOptions | undefined) => {
  const locale = resolveFormatLocale(tag, 'date');
  // On React Native the global is FormatJS's class, with the golden zone data the root layout loads.
  const Hermes = keptHermesDateTimeFormat();
  const hermes = Hermes === undefined ? undefined : onHermes(Hermes, locale, given);
  if (hermes !== undefined) return hermes;
  const FormatJs = (formatJsFor('date', locale) ?? (Hermes === undefined ? undefined : Intl.DateTimeFormat)) as FormatJsDateTimeFormat | undefined;
  if (FormatJs === undefined) return new Intl.DateTimeFormat(locale, given);
  const options = keepsDates(locale) && !isKeptDateShape(given) ? keptFallback(given) : given;
  const zone = options?.timeZone ?? '';
  if (UTC_ALIAS.test(zone)) return new FormatJs(locale, { ...options, timeZone: 'UTC' });
  if (zone === '' || OFFSET.test(zone)) return new FormatJs(locale, options);
  const { tzData = {} } = FormatJs;
  if (Object.keys(tzData).some((name) => !STATIC_ZONE.test(name))) {
    try {
      const format = new FormatJs(locale, options);
      if (Object.hasOwn(tzData, format.resolvedOptions().timeZone)) return format;
    } catch (error) {
      if (!String(error).includes('timeZone')) throw error;
    }
  }
  const utc = new FormatJs(locale, { ...options, timeZone: 'UTC' });
  try {
    return new ZoneSplit(utc, zone, Hermes ?? Intl.DateTimeFormat);
  } catch (error) {
    // A zone Hermes rejects (a device's tzdata older than it) takes FormatJS with the zone as given, as before.
    if (Hermes !== undefined && error instanceof RangeError) return new FormatJs(locale, options);
    throw new I18nError(`${tag}: its date set formats through FormatJS, and neither FormatJS nor the engine knows the time zone "${zone}"`);
  }
});

/**
 * The engine's own `Intl.DateTimeFormat` for its default zone, keyed by no locale: a full cache clear drops it, and a
 * registration, whose data never reaches it, keeps it. On React Native, the kept Hermes class: the device's zone.
 */
const cachedEngineDefault = memoizeFormatter(() => new (keptHermesDateTimeFormat() ?? Intl.DateTimeFormat)());

/**
 * The cached `Intl.DateTimeFormat` for this locale and option set, built for
 * the locale format resolution gives the `date` set: the language's own, or its
 * registry `format_locale` where CLDR has no dates for it.
 *
 * On the FormatJS path, and on React Native in every language, a call without `timeZone` is given the engine's own
 * zone (the device's): FormatJS's default is UTC whatever the engine's is. On React Native a date locale whose calendar
 * FormatJS cannot print (`DATE_CALENDARS`) formats through Hermes's own class, in that calendar. A zone neither
 * FormatJS nor the engine knows throws `I18nError` naming the language and the zone; on React Native a passed zone
 * Hermes rejects formats as FormatJS formats it, or throws its `RangeError`.
 * Where the language's last `catalogFor` call refused option sets outside `KEPT_DATE_OPTIONS` (outside production),
 * such a set throws `I18nError` naming the language and the options, in every language: the engine's own as well as
 * an add-on one, whose production Worker prints `keptFallback`'s kept set in its place.
 */
export function getDateTimeFormat(locale: LocaleTag, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  // Before the cache: a formatter cached for a call that did not refuse must not answer one that does.
  if (refusesUnkeptDates(locale) && !isKeptDateShape(options)) {
    throw new I18nError(
      `${locale}: the date options ${JSON.stringify(options)} are outside KEPT_DATE_OPTIONS, the option sets a Worker ` +
        'keeps for a language whose dates format through FormatJS, and catalogFor refuses them in every language ' +
        '(refuseUnkeptDates); in production such a language prints keptFallback’s kept set in their place, which may add fields',
    );
  }
  const onFormatJs = formatJsFor('date', resolveFormatLocale(locale, 'date')) !== undefined;
  if ((onFormatJs || keptHermesDateTimeFormat() !== undefined) && options?.timeZone === undefined) {
    return cachedDateTimeFormat(locale, { ...options, timeZone: cachedEngineDefault('').resolvedOptions().timeZone });
  }
  return cachedDateTimeFormat(locale, options);
}

/**
 * Format an instant. Accepts a `Date` or an epoch-milliseconds number; both are
 * absolute, which is the only thing that can be formatted into a locale.
 */
export function formatDate(
  value: Date | number,
  locale: LocaleTag,
  options?: Intl.DateTimeFormatOptions,
): string {
  return getDateTimeFormat(locale, options).format(value);
}

/**
 * Format an instant as parts, for a UI that needs to style a component of the
 * output (a large day-of-month, a de-emphasized year) without splitting a
 * formatted string by hand.
 */
export function formatDateToParts(
  value: Date | number,
  locale: LocaleTag,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatPart[] {
  return getDateTimeFormat(locale, options).formatToParts(value);
}
