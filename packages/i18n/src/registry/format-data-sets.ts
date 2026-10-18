/**
 * Which FormatJS data sets a language loads in an engine: the one rule
 * `writeFormatData` writes a Worker file by and `catalogFor` reads one by.
 */
import { I18nError } from '../shared/errors.js';
import { LANGUAGE_ALIASES } from './data.generated.js';
import { resolveFormatLocale } from './format-locale.js';
import { getLanguage, getPseudoLocale } from './languages.js';
import { FORMAT_DATA_SETS } from './sets.js';
import { parseSubtags } from './subtags.js';
import type { Engine, FormatDataSet } from './sets.js';

export type { FormatDataSet } from './sets.js';

/**
 * The registry language whose format data `tag` loads: `tag` itself, or a pseudo tag's own language. A pseudo tag
 * is told and read as the matcher reads it (`parseSubtags`, then the alias table): its language with its script, then
 * its language alone when the registry writes it in that script or the tag names none (`ar-XB`, `AR-xb`, `ara-XB` →
 * `ar`; `sh-XA` → `sr-Latn`; `pa-Arab-XB` has none, as `pa` is Gurmukhi). That is the locale the runtime resolves a
 * pseudo page to, so its data follows the tag, not the pseudo-locale's English `source`. `I18nError` for any other
 * tag.
 */
export function formatDataLanguage(tag: string): string {
  if (getLanguage(tag) !== undefined) return tag;
  const subtags = getPseudoLocale(tag) === undefined ? undefined : parseSubtags(tag);
  if (subtags !== undefined) {
    const [language = subtags.language, aliasScript] = (LANGUAGE_ALIASES[subtags.language] ?? subtags.language).split('-');
    const script = subtags.script ?? aliasScript;
    if (script !== undefined && getLanguage(`${language}-${script}`) !== undefined) return `${language}-${script}`;
    const bare = getLanguage(language);
    if (bare !== undefined && (script === undefined || bare.script === script)) return language;
  }
  throw new I18nError(`"${tag}" has no registry language, so it has no format data`);
}

/**
 * The sets of `tag` whose resolved data `engine` lacks. A set's resolved locale is `resolveFormatLocale(tag, set)`:
 * `tag` where the registry's `cldr[set]` is true, otherwise its `format_locale`. The set is listed when that
 * locale's `capabilities[engine][set]` is false. `tag` has a format-data file exactly when the list is non-empty.
 * A pseudo tag lists its own language's sets (`formatDataLanguage`: `ar-XB` lists `ar`'s); any other tag outside
 * the registry throws `I18nError` naming it.
 */
export function formatDataSets(tag: string, engine: Engine): readonly FormatDataSet[] {
  const code = formatDataLanguage(tag);
  return FORMAT_DATA_SETS.filter((set) => {
    const resolved = resolveFormatLocale(code, set);
    const language = getLanguage(resolved);
    if (language === undefined) {
      throw new I18nError(`"${code}" formats ${set} as "${resolved}", which is not a registry language`);
    }
    return !language.capabilities[engine][set];
  });
}
