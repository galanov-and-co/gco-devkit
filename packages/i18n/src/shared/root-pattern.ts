/**
 * The root-pattern assert (phase-7-cldr-data.md "Root-pattern assert"): an engine that claims a language without its
 * date data prints the ICU root pattern, `2026 M01 15`, instead of the language's month names. Workers and Node only;
 * the browser formatter never imports this module, so a visitor's older browser never throws.
 */
import { resolveFormatLocale } from '../registry/format-locale.js';
import { I18nError } from './errors.js';
import { getDateTimeFormat } from './format/date.js';
import { formatJsFor, withoutUnicodeKeys } from './format-data.js';
import type { LocaleTag } from './locale.js';

const PROBE = Date.UTC(2026, 0, 15, 12);
const ROOT_MONTH = /M\d\d/;
const checked = new Set<string>();

/** The part of FormatJS's date data for a locale that names its months. */
interface MonthNames {
  readonly month?: Readonly<Record<string, readonly string[]>>;
  readonly monthStandalone?: Readonly<Record<string, readonly string[]>>;
  /** The calendars it formats, preferred first: the probe prints in the first. */
  readonly ca?: readonly string[];
  readonly calendarData?: Readonly<Record<string, unknown>>;
}

/**
 * Whether `locale`'s date set formats through FormatJS with data naming no month with a root placeholder, read from
 * the data rather than printed: a FormatJS `DateTimeFormat` constructed for the probe parses the language's whole
 * pattern table (about 12 ms and 4 MiB per language). The probe prints its month from these names in the language's
 * first calendar. Calendar data names months per calendar (from 8.x every `locale-data` file but a carried one holds
 * `iso8601`'s), so data whose first calendar has its own is probed; so is data missing under the locale or its
 * canonical form, and a set on the engine's own `Intl`.
 */
function namesOwnMonths(locale: LocaleTag): boolean {
  const formatLocale = resolveFormatLocale(locale, 'date');
  const localeData = formatJsFor('date', formatLocale)?.localeData;
  if (localeData === undefined) return false;
  const dataLocale = withoutUnicodeKeys(formatLocale);
  return [dataLocale, ...Intl.getCanonicalLocales(dataLocale)].every((form) => {
    if (!Object.hasOwn(localeData, form)) return false;
    const data = localeData[form] as MonthNames;
    const calendar = data.ca?.[0];
    if (calendar === undefined || Object.hasOwn(data.calendarData ?? {}, calendar)) return false;
    const names = [data.month, data.monthStandalone].flatMap((widths) => Object.values(widths ?? {}).flat());
    return !names.some((name) => ROOT_MONTH.test(name));
  });
}

/** Throws, naming the language and set, when `locale`'s date formatter prints a root month placeholder; once per isolate. */
export function assertNoRootPattern(locale: LocaleTag): void {
  if (checked.has(locale)) return;
  if (!namesOwnMonths(locale)) {
    const printed = getDateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(
      PROBE,
    );
    if (ROOT_MONTH.test(printed)) {
      throw new I18nError(
        `${locale}: the date set prints the ICU root pattern "${printed}", so this runtime lacks the language's date data`,
      );
    }
  }
  checked.add(locale);
}
