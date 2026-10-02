import { toLocaleTag } from '@galanov-and-co/i18n';
import type { LocaleTag } from '@galanov-and-co/i18n';
import { match } from '@galanov-and-co/i18n/registry';
import type { Mode } from '@galanov-and-co/i18n/registry';

import { LOCALES, USER_FACING_LOCALES } from './locales.js';

/** The pseudo-locales `sync` resolves, lower-cased: a request for one is no request at all. */
const PSEUDO = new Set(
  LOCALES.filter((tag) => !(USER_FACING_LOCALES as readonly string[]).includes(tag)).map((tag) =>
    tag.toLowerCase(),
  ),
);

interface LanguageRange {
  readonly tag: string;
  readonly quality: number;
  readonly position: number;
}

/**
 * The tags of an `Accept-Language` header, most preferred first: by quality, then by position. A `*`, a range with
 * `q=0` and a range whose quality is not a number from 0 to 1 are dropped.
 */
export function languageRanges(header: string | undefined): string[] {
  if (header === undefined) return [];
  return header
    .split(',')
    .map((part, position): LanguageRange | undefined => {
      const [rawTag = '', ...parameters] = part.split(';');
      const tag = rawTag.trim();
      if (tag === '' || tag === '*') return undefined;
      const q = parameters
        .map((parameter) => parameter.trim())
        .find((parameter) => parameter.startsWith('q='));
      const quality = q === undefined ? 1 : Number(q.slice(2));
      if (!Number.isFinite(quality) || quality <= 0 || quality > 1) return undefined;
      return { tag, quality, position };
    })
    .filter((range): range is LanguageRange => range !== undefined)
    .sort((a, b) => b.quality - a.quality || a.position - b.position)
    .map((range) => range.tag);
}

/**
 * The language a request is answered in: its `Accept-Language` against the user-facing languages this Worker ships,
 * through the registry's matcher; `en` when nothing matches. A pseudo-locale is never a candidate, in any environment,
 * and a request for one is dropped before matching, so `ar-XB` does not reach `ar`: `sync`'s `.assetsignore` keeps
 * the pseudo catalogs out of every upload (decisions.md PD-106). Pseudo-locale checks belong to the frontend and mobile.
 */
export function negotiate(header: string | undefined, mode: Mode): LocaleTag {
  const requested = languageRanges(header).filter((tag) => !PSEUDO.has(tag.toLowerCase()));
  return toLocaleTag(match(requested, USER_FACING_LOCALES, { mode }));
}
