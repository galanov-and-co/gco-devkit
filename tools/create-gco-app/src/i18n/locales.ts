/**
 * Locale-flag resolution for the `create` command.
 *
 * Turns `--default-locale` / repeatable `--locale` into the `I18nConfig` that
 * lands in `.gco.spec.json`. Every guard here fails the scaffold loudly: a
 * malformed tag written into the manifest would propagate to Astro's locale
 * list, Expo's `supportedLocales`, and the catalog filenames before anyone
 * noticed.
 */

import { DEFAULT_I18N } from '../manifest/read.js';
import type { I18nConfig } from '../manifest/read.js';
import { canonicalizeLocaleTag } from './locale-tag.js';
import {
  PSEUDO_LOCALE_TAG,
  checkPseudoLocaleBounds,
  isPseudoLocale,
} from './pseudo-locale.js';

/** Raw CLI input — both flags are optional. */
export interface LocaleFlags {
  defaultLocale?: string | undefined;
  locales?: string[] | undefined;
}

/**
 * Validate one tag and return its canonical spelling (`pt-br` → `pt-BR`), so a
 * tag has exactly one form in the manifest and in every derived config.
 *
 * Well-formedness is `locale-tag.ts`'s definition, shared with the doctor rule —
 * a tag the CLI refuses must not be a tag the doctor accepts.
 */
function canonicalize(tag: string, flag: string): string {
  const canonical = canonicalizeLocaleTag(tag);
  if (canonical === null) {
    throw new Error(
      `Invalid ${flag} "${tag}": not a valid BCP 47 locale tag (expected e.g. "en", "de", "pt-BR").`,
    );
  }
  // A pseudo-locale is never REQUESTED. `portfolio/rules/i18n.md` §1 permits one in
  // the manifest and bounds it — at most one, region `XA`, `en` default, listed
  // after the default — and the scaffolder is what emits it under those bounds.
  // Accepting one here would let a flag write a declaration the bounds reject,
  // and the failure would surface three surfaces downstream as a doctor report
  // on a manifest the CLI itself wrote. A named message beats a raw error.
  if (isPseudoLocale(canonical)) {
    throw new Error(
      `Invalid ${flag} "${tag}": "${canonical}" is a pseudo-locale (its region subtag is ` +
        `private-use). A pseudo-locale is not a market and is not requested — the scaffolder ` +
        `emits it, bounded by portfolio/rules/i18n.md §1. Drop the flag.`,
    );
  }
  return canonical;
}

/**
 * Append the pseudo-locale to a declaration the SCAFFOLDER is producing — the
 * one place `en-XA` enters a manifest.
 *
 * **The gate is §1's own bounds, not a re-derived condition.** The candidate
 * declaration is handed to `checkPseudoLocaleBounds`, and the pseudo-locale is
 * kept only when that returns nothing. Two consequences the plan states as
 * separate requirements therefore hold by construction rather than by a second
 * implementation of the same rule:
 *
 *  - **Only an `en` default gets one.** `--default-locale de` is existing,
 *    supported behaviour and stays supported; its declaration simply comes back
 *    without a pseudo-locale, because the `non-en-default-with-pseudo-locale`
 *    bound rejects the candidate. Refusing such a scaffold instead would be a
 *    breaking CLI change.
 *  - **It is APPENDED, never prepended.** Negotiation takes the first
 *    language-subtag match in declaration order, so `en` preceding `en-XA` is
 *    what stops every `en-*` header resolving to the pseudo-locale — and the
 *    `pseudo-locale-before-default` bound is what would reject the candidate if
 *    a future edit put it anywhere else.
 *
 * A declaration this rejects is returned unchanged: the failure direction is a
 * project with no pseudo-locale, never a manifest the bounds refuse.
 */
function withScaffoldedPseudoLocale(config: I18nConfig): I18nConfig {
  const candidate: I18nConfig = {
    defaultLocale: config.defaultLocale,
    locales: [...config.locales, PSEUDO_LOCALE_TAG],
  };
  return checkPseudoLocaleBounds(candidate).length === 0 ? candidate : config;
}

/**
 * Resolve the CLI's locale flags into the manifest's `i18n` block.
 *
 * - Neither flag → the default declaration (`en`, plus the pseudo-locale).
 * - `--locale` only → the first one becomes the default.
 * - `--default-locale` only → it becomes the sole market locale.
 *
 * Every path here produces a declaration the SCAFFOLDER authored, so every one
 * of them goes through `withScaffoldedPseudoLocale`. The paths that do NOT are
 * the two that produce someone else's declaration: `createProject`'s explicit
 * `i18n` option, which passes a caller's block through verbatim, and
 * `readI18n`'s back-fill for a manifest written before the i18n contract, which
 * must not gain a locale its project has no catalog for.
 *
 * Throws on a malformed tag, a pseudo-locale supplied through either flag, a
 * duplicate `--locale`, or a `--default-locale` that is not among the declared
 * locales.
 *
 * The list comes back in DECLARATION order, with the pseudo-locale last. The
 * default locale is a member of it but is not necessarily first: `--locale de
 * --locale en --default-locale en` returns `['de', 'en', 'en-XA']`.
 */
export function resolveLocaleFlags(flags: LocaleFlags): I18nConfig {
  const locales: string[] = [];
  const seen = new Map<string, string>();

  for (const raw of flags.locales ?? []) {
    const tag = canonicalize(raw, '--locale');
    const previous = seen.get(tag);
    if (previous !== undefined) {
      throw new Error(
        `Duplicate locale "${previous}" — each --locale must be passed once.`,
      );
    }
    seen.set(tag, tag);
    locales.push(tag);
  }

  if (flags.defaultLocale === undefined) {
    if (locales.length === 0) {
      return withScaffoldedPseudoLocale({
        defaultLocale: DEFAULT_I18N.defaultLocale,
        locales: [...DEFAULT_I18N.locales],
      });
    }
    return withScaffoldedPseudoLocale({ defaultLocale: locales[0]!, locales });
  }

  const defaultLocale = canonicalize(flags.defaultLocale, '--default-locale');

  if (locales.length === 0) {
    return withScaffoldedPseudoLocale({ defaultLocale, locales: [defaultLocale] });
  }

  // The default locale must be one the project actually ships — otherwise every
  // unnegotiated request resolves to a locale with no catalog.
  if (!seen.has(defaultLocale)) {
    throw new Error(
      `--default-locale "${defaultLocale}" is not among the --locale values (${locales.join(', ')}).`,
    );
  }

  return withScaffoldedPseudoLocale({ defaultLocale, locales });
}
