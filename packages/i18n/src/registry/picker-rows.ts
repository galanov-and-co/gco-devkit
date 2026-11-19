/**
 * The rows a language picker draws for one page, from the page's own `t`: the names `gco-i18n sync` merges into each
 * built catalog (`language.<tag>`, and `language.fallback` listing the tags named in English). Runtime-safe, so a
 * Worker's server render and a mobile app build the same rows a static page does.
 */
import { I18nError } from '../shared/errors.js';
import { createComparator } from '../shared/format/collator.js';
import { toLocaleTag } from '../shared/locale.js';
import type { T } from '../shared/t.js';
import { LANGUAGES, getPseudoLocale } from './languages.js';
import type { Direction } from './types.js';

export interface PickerRow {
  readonly tag: string;
  /** The language's name in itself: the registry's `nativeName`. */
  readonly own: string;
  /** The language's name in the page's language. */
  readonly name: string;
  /** `en` when `name` is the English fallback, which a row marks `lang="en"`; absent when it is in the page's language. */
  readonly nameLang?: 'en';
  readonly dir: Direction;
  /** The row's link, present when `hrefFor` is given. */
  readonly href?: string;
  /** Whether this is the page's own language. */
  readonly current: boolean;
}

export interface PickerRowsOptions {
  /** The page's language. */
  readonly page: string;
  /** The tags the component ships; pseudo-locales are dropped. */
  readonly shipped: readonly string[];
  /** The page's `t`, over a built catalog that holds the shipped languages' names. */
  readonly t: T;
  /** Each row's link; left out where a row is pressed rather than followed (a mobile sheet). */
  readonly hrefFor?: (tag: string) => string;
}

const BY_CODE = new Map(LANGUAGES.map((language) => [language.code, language]));
/** Root collation, so the rows keep one order on every page. */
const byOwnName = createComparator(toLocaleTag('und'));

/**
 * One row per shipped registry language, pseudo-locales dropped (`portfolio/rules/i18n.md` §3), ordered by their own
 * names. A shipped tag outside the registry throws, and so does one the catalog has no name for, as `t` does for
 * any missing key.
 */
export function pickerRows({ page, shipped, t, hrefFor }: PickerRowsOptions): PickerRow[] {
  const english = new Set(t('language.fallback').split(/\s+/).filter((tag) => tag !== ''));
  const rows: PickerRow[] = [];
  for (const tag of shipped) {
    if (getPseudoLocale(tag)?.code === tag) continue;
    const language = BY_CODE.get(tag);
    if (language === undefined) throw new I18nError(`"${tag}" is not a registry language, spelt as the registry spells it`);
    rows.push({
      tag,
      own: language.nativeName,
      name: t(`language.${tag}`),
      ...(english.has(tag) ? { nameLang: 'en' as const } : {}),
      dir: language.direction,
      ...(hrefFor === undefined ? {} : { href: hrefFor(tag) }),
      current: tag === page,
    });
  }
  return rows.sort((a, b) => byOwnName(a.own, b.own));
}
