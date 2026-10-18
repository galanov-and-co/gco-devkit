/**
 * Where the product runs, and the pseudo-locales only production hides. A leaf of the registry, so a Worker's
 * `catalogFor` checks both without bundling the language rows (`match.ts` and `languages.ts` decode those).
 */
import { I18nError } from '../shared/errors.js';
import { PSEUDO_ROWS } from './data.generated.js';
import { parseSubtags } from './subtags.js';

/** Where the product runs. Only `production` hides the pseudo-locales. */
export type Mode = 'production' | 'staging' | 'development';

const MODES: readonly Mode[] = ['production', 'staging', 'development'];

/** Refuse a mode outside {@link Mode}: a misspelt `prod` would otherwise read as not production. */
export function assertMode(mode: string): asserts mode is Mode {
  if (!(MODES as readonly string[]).includes(mode)) {
    throw new I18nError(`Unknown mode "${mode}"; expected one of ${MODES.join(', ')}`);
  }
}

/** Each registry pseudo-locale's code by its region (`XA` → `en-XA`): private use, so no real locale has one. */
const PSEUDO_BY_REGION: ReadonlyMap<string, string> = new Map(
  PSEUDO_ROWS.map(([code]): [string, string] => [code.slice(code.lastIndexOf('-') + 1), code]),
);

/**
 * The registry pseudo-locale `tag` names, read off its region subtag as the matcher parses the tag
 * (`portfolio/rules/i18n.md` §1): `ar-XB` for `ar-XB`, `AR-xb`, `ar-Arab-XB` or `ar-XB-u-nu-latn`. `undefined` for
 * any other region and for a tag the matcher skips as malformed.
 */
export function pseudoLocaleCode(tag: string): string | undefined {
  const region = parseSubtags(tag)?.region;
  return region === undefined ? undefined : PSEUDO_BY_REGION.get(region);
}

/** Whether `tag` names a registry pseudo-locale (`en-XA`, `ar-XB`), told by its region as {@link pseudoLocaleCode}. */
export function isPseudoLocale(tag: string): boolean {
  return pseudoLocaleCode(tag) !== undefined;
}
