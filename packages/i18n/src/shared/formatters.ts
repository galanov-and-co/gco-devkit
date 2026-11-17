/**
 * The formatters icu-minify's formatter calls, resolved for one language from
 * the registry (Phase 5): plural rules through `pluralRuleFor`, numbers and
 * dates through `resolveFormatLocale`, each memoized.
 */
import type { PluralRule } from '../registry/format-locale.js';
import { getDateTimeFormat } from './format/date.js';
import { getNumberFormat } from './format/number.js';
import { getPluralRules } from './format/plural.js';
import type { LocaleTag } from './locale.js';

/** What icu-minify's formatter calls, resolved for one language from the registry (Phase 5). */
export interface Formatters {
  getPluralRules(locale: string, options?: Intl.PluralRulesOptions): PluralRule;
  getNumberFormat(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat;
  getDateTimeFormat(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat;
}

/**
 * The formatters for `locale`. Each resolves for `locale` whatever locale
 * string the formatter passes, since a catalog is formatted as one language.
 */
export function formattersFor(locale: LocaleTag): Formatters {
  return {
    getPluralRules: (_locale, options) => getPluralRules(locale, options),
    getNumberFormat: (_locale, options) => getNumberFormat(locale, options),
    getDateTimeFormat: (_locale, options) => getDateTimeFormat(locale, options),
  };
}
