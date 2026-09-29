/**
 * The root-pattern assert (phase-7-cldr-data.md "Root-pattern assert"): an engine that claims a language without its
 * date data prints the ICU root pattern, `2026 M01 15`, instead of the language's month names. Workers and Node only;
 * the browser formatter never imports this module, so a visitor's older browser never throws.
 */
import { I18nError } from './errors.js';
import { getDateTimeFormat } from './format/date.js';
import type { LocaleTag } from './locale.js';

const PROBE = Date.UTC(2026, 0, 15, 12);
const ROOT_MONTH = /M\d\d/;
const checked = new Set<string>();

/** Throws, naming the language and set, when `locale`'s date formatter prints a root month placeholder; once per isolate. */
export function assertNoRootPattern(locale: LocaleTag): void {
  if (checked.has(locale)) return;
  const printed = getDateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(
    PROBE,
  );
  if (ROOT_MONTH.test(printed)) {
    throw new I18nError(
      `${locale}: the date set prints the ICU root pattern "${printed}", so this runtime lacks the language's date data`,
    );
  }
  checked.add(locale);
}
