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
 * `Intl.PluralRules` is required even though this package ships no plural
 * helper: the message runtimes on both platforms pluralize through it.
 */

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
   * locale. This is the polyfill-installed-but-locale-data-forgotten case, the
   * single most common React Native i18n defect.
   */
  readonly missingLocaleData: readonly string[];
}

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
function hasLocaleData(constructor: LocaleAwareConstructor, locale: LocaleTag): boolean {
  try {
    return constructor.supportedLocalesOf([locale], { localeMatcher: 'lookup' }).length > 0;
  } catch {
    return false;
  }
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
      if (!hasLocaleData(constructor, locale)) {
        missingLocaleData.push(`${api}:${locale}`);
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
