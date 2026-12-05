/**
 * Date and time formatting.
 *
 * The locale is the second parameter and it is required — a wrapper that could
 * fall back to the runtime's ambient locale would produce different output in a
 * Worker, in a build step and on a phone, and none of those differences show up
 * in a test that runs in only one of them.
 */

import { resolveFormatLocale } from '../../registry/format-locale.js';
import { I18nError } from '../errors.js';
import { formatJsFor, keepsDates, refusesUnkeptDates } from '../format-data.js';
import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';
import { isKeptDateShape, keptFallback } from './kept-dates.js';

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

/**
 * A FormatJS formatter for a zone FormatJS holds no data for: the engine's own `Intl` gives the zone's wall-clock
 * time, which FormatJS formats as UTC, and the engine's offset label (`GMT+7`, `GMT-3:30`, `GMT+0`) replaces each zone
 * name FormatJS prints. A Worker never loads FormatJS's time-zone data, so every zone but UTC and an offset formats
 * this way there.
 */
class ZoneSplit implements Intl.DateTimeFormat {
  private readonly clock: Intl.DateTimeFormat;

  constructor(
    private readonly utc: Intl.DateTimeFormat,
    zone: string,
  ) {
    this.clock = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      era: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      timeZoneName: 'shortOffset',
    });
  }

  private wall(date: Date | number | bigint | undefined): Wall {
    const at = date === undefined ? Date.now() : Number(date);
    const part = Object.fromEntries(this.clock.formatToParts(at).map(({ type, value }) => [type, value]));
    const wall = new Date(0);
    wall.setUTCFullYear(part['era'] === 'BC' ? 1 - Number(part['year']) : Number(part['year']), Number(part['month']) - 1, Number(part['day']));
    wall.setUTCHours(Number(part['hour']), Number(part['minute']), Number(part['second']), ((at % 1000) + 1000) % 1000);
    return { at: wall.getTime(), label: part['timeZoneName'] ?? '' };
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

/**
 * On the FormatJS path, a zone FormatJS formats itself is UTC or a name of it, an offset, or one its loaded time-zone
 * data holds; any other is split (`ZoneSplit`), and every named zone while no data is loaded, 8.2.2's static
 * `Etc/GMT±N` zones among them. Where the language's data is kept to `KEPT_DATE_OPTIONS`, another
 * option set formats as `keptFallback`'s kept set.
 */
const cachedDateTimeFormat = memoizeFormatter((tag, given: Intl.DateTimeFormatOptions | undefined) => {
  const locale = resolveFormatLocale(tag, 'date');
  const FormatJs = formatJsFor('date', locale) as FormatJsDateTimeFormat | undefined;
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
    return new ZoneSplit(utc, zone);
  } catch {
    throw new I18nError(`${tag}: its date set formats through FormatJS, and neither FormatJS nor the engine knows the time zone "${zone}"`);
  }
});

/**
 * The engine's own `Intl.DateTimeFormat` for its default zone, keyed by no locale: a full cache clear drops it, and a
 * registration, whose data never reaches it, keeps it.
 */
const cachedEngineDefault = memoizeFormatter(() => new Intl.DateTimeFormat());

/**
 * The cached `Intl.DateTimeFormat` for this locale and option set, built for
 * the locale format resolution gives the `date` set: the language's own, or its
 * registry `format_locale` where CLDR has no dates for it.
 *
 * On the FormatJS path a call without `timeZone` is given the engine's own zone: FormatJS's default is UTC whatever
 * the engine's is. A zone neither FormatJS nor the engine knows throws `I18nError` naming the language and the zone.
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
  if (onFormatJs && options?.timeZone === undefined) {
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
