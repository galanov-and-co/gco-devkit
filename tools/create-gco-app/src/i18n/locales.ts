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
  return canonical;
}

/**
 * Resolve the CLI's locale flags into the manifest's `i18n` block.
 *
 * - Neither flag → the single-locale default (`en`).
 * - `--locale` only → the first one becomes the default.
 * - `--default-locale` only → it becomes the sole locale.
 *
 * Throws on a malformed tag, a duplicate `--locale`, or a `--default-locale`
 * that is not among the declared locales.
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
      return { defaultLocale: DEFAULT_I18N.defaultLocale, locales: [...DEFAULT_I18N.locales] };
    }
    return { defaultLocale: locales[0]!, locales };
  }

  const defaultLocale = canonicalize(flags.defaultLocale, '--default-locale');

  if (locales.length === 0) {
    return { defaultLocale, locales: [defaultLocale] };
  }

  // The default locale must be one the project actually ships — otherwise every
  // unnegotiated request resolves to a locale with no catalog.
  if (!seen.has(defaultLocale)) {
    throw new Error(
      `--default-locale "${defaultLocale}" is not among the --locale values (${locales.join(', ')}).`,
    );
  }

  return { defaultLocale, locales };
}
