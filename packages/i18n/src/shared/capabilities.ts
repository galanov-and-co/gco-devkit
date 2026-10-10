/**
 * The `Intl` capability probe.
 *
 * Hermes — the engine React Native actually ships — implements `Intl` in part.
 * `Collator` is complete; `DateTimeFormat` and `NumberFormat` exist but delegate
 * to the platform's own ICU, so their options and locale data differ between
 * iOS and Android; `PluralRules`, `RelativeTimeFormat` and `ListFormat` are
 * absent entirely. A polyfill closes that gap, and this probe is how a build
 * finds out the polyfill did not run — at startup, loudly, instead of shipping
 * a subtly wrong date to a market nobody on the team reads.
 *
 * Call it on React Native only. A web page or a Worker formats a set its engine
 * lacks through the FormatJS classes `registerFormatData` holds, which the probe
 * cannot see: there it would refuse every language with a set its engine lacks,
 * though each formats correctly. The registry's `capabilities` flags record
 * which sets each engine lacks.
 *
 * `Intl.PluralRules` is required even though this package ships no plural
 * helper: the message runtimes on both platforms pluralize through it. Its
 * locale data is not checked for a language whose plurals are only `other`:
 * that language pluralizes through `pluralRuleFor`'s fixed rule instead. It is
 * checked for the locale the language's numbers and relative times format as
 * (`ru` for `kbd`): FormatJS selects the plural form inside either by that
 * locale's rules, and without them prints the `other` form for every count.
 *
 * `Collator` must exist, but its locale data is never checked: a language with
 * no collation of its own (ba, mi and about half the registry) reports none,
 * and sorts correctly in root order.
 */

import { hasOtherOnlyPlurals, resolveFormatLocale } from '../registry/format-locale.js';
import type { FormatDataSet } from '../registry/sets.js';
import { IntlCapabilityError } from './errors.js';
import type { LocaleTag } from './locale.js';

/** The `Intl` constructors a GCO project depends on. */
export const REQUIRED_INTL_APIS = [
  'Collator',
  'DateTimeFormat',
  'ListFormat',
  'NumberFormat',
  'PluralRules',
  'RelativeTimeFormat',
] as const;

export type RequiredIntlApi = (typeof REQUIRED_INTL_APIS)[number];

/** A constructor exposing the standard `supportedLocalesOf` static. */
interface LocaleAwareConstructor {
  supportedLocalesOf(locales: readonly string[], options?: { localeMatcher?: string }): string[];
}

export interface IntlCapabilityReport {
  /** Constructors absent from this runtime, e.g. `['ListFormat']`. */
  readonly missingApis: readonly RequiredIntlApi[];
  /**
   * `<Api>:<locale>` pairs whose constructor exists but reports no data for the
   * locale (never `Collator`, nor `PluralRules` for a plurals: other language's
   * own tag).
   * A data-bearing constructor is checked, and named, at the locale that formats
   * the set: `DateTimeFormat:id` for `ace`, whose dates format as Indonesian.
   * This is the polyfill-installed-but-locale-data-forgotten case, the single
   * most common React Native i18n defect.
   */
  readonly missingLocaleData: readonly string[];
}

/** The data set each data-bearing constructor formats, checked at the locale that formats it (PD-112). */
const DATA_SET: Partial<Record<RequiredIntlApi, FormatDataSet>> = {
  DateTimeFormat: 'date',
  ListFormat: 'list',
  NumberFormat: 'number',
  RelativeTimeFormat: 'relativeTime',
};

function readConstructor(api: RequiredIntlApi): LocaleAwareConstructor | undefined {
  const candidate = (Intl as unknown as Record<string, unknown>)[api];
  return typeof candidate === 'function' ? (candidate as unknown as LocaleAwareConstructor) : undefined;
}

/**
 * Whether `constructor` reports data for `locale`.
 *
 * `supportedLocalesOf` is used with the `lookup` matcher so the answer is
 * "there is data for this tag or a prefix of it" (`de-CH` resolving through
 * `de` is fine) rather than "best fit" guesswork. A constructor that throws on
 * the call is treated as having no data.
 */
function hasLocaleData(constructor: LocaleAwareConstructor, locale: string): boolean {
  try {
    return constructor.supportedLocalesOf([locale], { localeMatcher: 'lookup' }).length > 0;
  } catch {
    return false;
  }
}

/**
 * The locales `tag` needs plural rules for: its own, unless its plurals are only `other` (FormatJS ships none for
 * it, PD-107), and the locale its numbers and its relative times format as where that is another language's.
 */
function pluralLocales(tag: string): string[] {
  const formatsAs = [resolveFormatLocale(tag, 'number'), resolveFormatLocale(tag, 'relativeTime')];
  return [...new Set([...(hasOtherOnlyPlurals(tag) ? [] : [tag]), ...formatsAs.filter((each) => each !== tag)])];
}

/**
 * Inspect the runtime without throwing. `locales` is optional: pass the
 * project's declared locales to check locale data as well as the constructors.
 */
export function detectIntlCapabilities(locales: readonly LocaleTag[] = []): IntlCapabilityReport {
  const missingApis: RequiredIntlApi[] = [];
  const missingLocaleData: string[] = [];

  for (const api of REQUIRED_INTL_APIS) {
    const constructor = readConstructor(api);
    if (constructor === undefined) {
      missingApis.push(api);
      continue;
    }
    for (const locale of locales) {
      // A language without its own collation sorts in root order, which is correct for it (PD-112).
      if (api === 'Collator') continue;
      // A language CLDR has no data for in a set formats it with its registry format locale (ace's dates as id's),
      // so that locale's data is the one it needs.
      const set = DATA_SET[api];
      const needed = api === 'PluralRules' ? pluralLocales(locale) : [set === undefined ? locale : resolveFormatLocale(locale, set)];
      for (const each of needed) {
        if (!hasLocaleData(constructor, each)) missingLocaleData.push(`${api}:${each}`);
      }
    }
  }

  return { missingApis, missingLocaleData };
}

/**
 * Assert the runtime can format correctly, or throw {@link IntlCapabilityError}.
 *
 * Call this once at application startup, after the polyfill entry and its
 * locale data have been imported. It never degrades silently — a runtime that
 * cannot format is a broken build, not a slightly worse one.
 */
export function assertIntlCapabilities(locales: readonly LocaleTag[] = []): void {
  const { missingApis, missingLocaleData } = detectIntlCapabilities(locales);
  if (missingApis.length > 0 || missingLocaleData.length > 0) {
    throw new IntlCapabilityError(
      missingApis.map((api) => `Intl.${api}`),
      missingLocaleData,
    );
  }
}
