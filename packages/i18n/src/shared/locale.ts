/**
 * BCP 47 language tags.
 *
 * The branded {@link LocaleTag} type is what makes "pass the locale explicitly"
 * checkable: a wrapper that accepts `LocaleTag` cannot be handed an arbitrary
 * `string`, so every locale in the system passes through one validating call at
 * the boundary instead of being assembled ad hoc at each call site.
 *
 * Validation is pure string work — deliberately no `Intl` dependency, because
 * this module has to answer on a runtime whose `Intl` is exactly what we are
 * about to probe.
 */

import { InvalidLocaleTagError } from './errors.js';

declare const localeTagBrand: unique symbol;

/**
 * A canonically-spelled BCP 47 tag: `language[-Script][-REGION][-variant...]`.
 *
 * Obtain one with {@link toLocaleTag} or {@link canonicalizeLocaleTag}; the
 * brand exists so a raw string cannot reach a formatter unvalidated.
 */
export type LocaleTag = string & { readonly [localeTagBrand]: true };

/**
 * Canonical shape and casing: lowercase 2- or 3-letter language, Title-case
 * script, uppercase alpha or 3-digit region, lowercase variants.
 *
 * BCP 47 also admits a 4-letter reserved and a 5-to-8-letter registered
 * language subtag. Neither names a market anyone ships to, and admitting them
 * makes `english` a valid tag — so this accepts ISO 639 language subtags only.
 *
 * Single-character subtags — the `-u-`, `-t-` and `-x-` singletons that open an
 * extension or private-use sequence — match nothing here and are therefore
 * rejected: a calendar or collation preference is not a market.
 */
const CANONICAL_TAG =
  /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?(?:-(?:[0-9a-z]{5,8}|[0-9][0-9a-z]{3}))*$/;

/**
 * Whether `value` is a canonically-spelled BCP 47 tag.
 *
 * Shape and casing only. `zz-ZZ` passes: this is not a lookup against the IANA
 * subtag registry, and deprecated aliases (`iw`, `in`) are not rewritten to
 * their modern spellings.
 */
export function isLocaleTag(value: string): value is LocaleTag {
  return CANONICAL_TAG.test(value);
}

/** Validate `value` and return it as a {@link LocaleTag}, or throw. */
export function toLocaleTag(value: string): LocaleTag {
  if (!isLocaleTag(value)) {
    throw new InvalidLocaleTagError(value);
  }
  return value;
}

/** Title-case a script subtag: `latn` -> `Latn`. */
function titleCase(subtag: string): string {
  return subtag.charAt(0).toUpperCase() + subtag.slice(1).toLowerCase();
}

/**
 * Repair the casing of a structurally-valid tag: `pt-br` -> `pt-BR`,
 * `SR-latn-rs` -> `sr-Latn-RS`. Returns `null` when the tag's *shape* is wrong
 * (`en_US`, `english`, `en-US-u-ca-buddhist`) — casing is the only thing this
 * fixes.
 *
 * Alias tags are **not** rewritten: `iw` stays `iw` and `deu` stays `deu`,
 * which keeps this module free of `Intl` (see the module comment). The registry
 * matcher (`match` in `registry/match.ts`) rewrites aliases before it compares,
 * so a request for `deu` resolves to a declared `de`.
 */
export function canonicalizeLocaleTag(value: string): LocaleTag | null {
  const subtags = value.split('-');
  const [language, ...rest] = subtags;
  if (language === undefined) {
    return null;
  }

  const canonical: string[] = [language.toLowerCase()];
  for (const subtag of rest) {
    if (subtag.length === 4 && /^[A-Za-z]{4}$/.test(subtag)) {
      canonical.push(titleCase(subtag));
    } else if (/^[A-Za-z]{2}$/.test(subtag)) {
      canonical.push(subtag.toUpperCase());
    } else {
      canonical.push(subtag.toLowerCase());
    }
  }

  const joined = canonical.join('-');
  return isLocaleTag(joined) ? joined : null;
}
