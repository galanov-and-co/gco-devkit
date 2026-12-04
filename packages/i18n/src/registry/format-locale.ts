/**
 * Format resolution (decisions.md PD-05, PD-52): which locale formats each data
 * set for a language.
 *
 * Where CLDR has the language's data for a set, and the pinned FormatJS has it
 * too (installed or carried; decision 78), the language formats with its own
 * tag. Otherwise it formats with its `format_locale`, for that set only, so own
 * dates can sit beside proxy list words. A `format_locale` is a formatting
 * target, not a market tag: a registry language, or a tag such as `en-ZA` or
 * `en-u-nu-mtei` the pinned FormatJS resolves exactly. Plural rules are the
 * exception: a language without CLDR plural rules takes `other` for every
 * count, never its proxy's rules, and a language with them that the engine
 * does not claim selects with its plural locale (decisions.md PD-140).
 *
 * This module reads only the compact `format.generated.ts`, so the `.` entry's
 * formatters do not carry the registry.
 *
 * Here a set CLDR has resolves to the language's own tag whatever the engine
 * prints; a runtime that lacks that data loads it as FormatJS data
 * (`shared/format-data.ts`).
 */
import { I18nError } from '../shared/errors.js';
import { FORMAT_PROXIES, PLURAL_LOCALES, PLURALS_OTHER, SCRIPTED_CODES } from './format.generated.js';
import { DATA_SETS } from './sets.js';
import type { DataSet } from './sets.js';

const PLURALS_OTHER_SET = new Set(PLURALS_OTHER);

/**
 * The registry code a tag formats as: the tag itself, else the tag cut back one
 * subtag at a time (`ny-MW` → `ny`, `sr-Latn-RS` → `sr-Latn`), else, for a tag
 * without a script, the one scripted code the registry holds its language as
 * (`kaa-UZ` → `kaa-Latn`, as `match` resolves it; `kaa-Cyrl` stays unmatched).
 * `undefined` when none is a code `known` accepts.
 */
function registryCode(tag: string, known: (code: string) => boolean): string | undefined {
  let candidate = tag;
  for (;;) {
    if (known(candidate)) return candidate;
    const cut = candidate.lastIndexOf('-');
    if (cut === -1) break;
    candidate = candidate.slice(0, cut);
  }
  const [language = '', second = ''] = tag.split('-');
  if (/^[a-z]{4}$/i.test(second)) return undefined;
  const scripted = SCRIPTED_CODES[language.toLowerCase()];
  return scripted !== undefined && known(scripted) ? scripted : undefined;
}

/**
 * The locale to format `set` with for `tag`: the tag itself where CLDR and the
 * pinned FormatJS have the language's data for the set, else its registry
 * `format_locale`. A tag the
 * registry does not proxy (`de-CH`, `pt-BR`) is returned unchanged.
 *
 * @throws I18nError when the registry marks the set missing and declares no
 * `format_locale`; the registry test refuses such an entry first.
 */
export function resolveFormatLocale(tag: string, set: DataSet): string {
  const code = registryCode(tag, (candidate) => candidate in FORMAT_PROXIES);
  if (code === undefined) return tag;
  const [formatLocale, missing] = FORMAT_PROXIES[code] ?? [null, 0];
  if ((missing & (1 << DATA_SETS.indexOf(set))) === 0) return tag;
  if (formatLocale === null) {
    throw new I18nError(
      `CLDR or the pinned FormatJS has no ${set} data for "${code}" and the registry declares no format_locale for it; ` +
        'add one to packages/i18n/registry/languages.yaml',
    );
  }
  return formatLocale;
}

/** A plural rule selector: the part of `Intl.PluralRules` the formatters use. */
export interface PluralRule {
  select(value: number): Intl.LDMLPluralRule;
}

const OTHER_ONLY: PluralRule = Object.freeze({ select: (): Intl.LDMLPluralRule => 'other' });

/** Whether the registry marks `tag`'s language `plurals: other`. */
export function hasOtherOnlyPlurals(tag: string): boolean {
  return registryCode(tag, (candidate) => PLURALS_OTHER_SET.has(candidate)) !== undefined;
}

/**
 * The locale `Intl.PluralRules` is built with for `tag`: the tag itself where the engine claims it (the `lookup`
 * matcher, so not through the engine's default locale), else the registry's plural locale for its language, whose
 * CLDR plural rules are the language's (decisions.md PD-140). An engine builds a language it does not claim with its
 * default locale's rules, which follow the host: a Russian Firefox selects `one` for 21 in `ny`. The engine is
 * asked on every call, since a polyfill's claim changes as locale data loads. A tag with no plural locale is
 * returned unchanged. The engine is not asked whether it claims the plural locale: every probed engine does, and one
 * outside the probe that does not builds the rule with its default locale, as it would for the tag.
 */
function pluralLocale(tag: string): string {
  const code = registryCode(tag, (candidate) => candidate in PLURAL_LOCALES);
  const named = code === undefined ? undefined : PLURAL_LOCALES[code];
  if (named === undefined) return tag;
  return Intl.PluralRules.supportedLocalesOf([tag], { localeMatcher: 'lookup' }).length > 0 ? tag : named;
}

/**
 * The plural rule for `tag`: `other` for every count where the registry says
 * CLDR has no plural rules for the language (`plurals: other`), else
 * `Intl.PluralRules` for `pluralLocale(tag)`, built by `create` (the caller's cache).
 */
export function pluralRuleFor(
  tag: string,
  create: (locale: string) => PluralRule = (locale) => new Intl.PluralRules(locale),
): PluralRule {
  return hasOtherOnlyPlurals(tag) ? OTHER_ONLY : create(pluralLocale(tag));
}
