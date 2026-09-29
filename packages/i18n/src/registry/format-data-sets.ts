/**
 * Which FormatJS data sets a language loads in an engine (D13, option B;
 * phase-7-cldr-data.md "Design"): the one rule `writeFormatData` writes a
 * Worker file by and `catalogFor` reads one by.
 */
import { I18nError } from '../shared/errors.js';
import { resolveFormatLocale } from './format-locale.js';
import { getLanguage, getPseudoLocale } from './languages.js';
import { FORMAT_DATA_SETS } from './sets.js';
import type { Engine, FormatDataSet } from './sets.js';

export type { FormatDataSet } from './sets.js';

/** The registry language `tag` names, a pseudo tag its source's; `I18nError` for any other tag. */
function registryCode(tag: string): string {
  if (getLanguage(tag) !== undefined) return tag;
  const pseudo = getPseudoLocale(tag);
  if (pseudo !== undefined) return pseudo.source;
  throw new I18nError(`"${tag}" is not a registry language or pseudo-locale, so it has no format data`);
}

/**
 * The sets of `tag` whose resolved data `engine` lacks. A set's resolved locale is `resolveFormatLocale(tag, set)`:
 * `tag` where the registry's `cldr[set]` is true, otherwise its `format_locale`. The set is listed when that
 * locale's `capabilities[engine][set]` is false. `tag` has a format-data file exactly when the list is non-empty.
 * A pseudo tag lists its `source`'s sets (`en`: none); any other tag outside the registry throws `I18nError`
 * naming it.
 */
export function formatDataSets(tag: string, engine: Engine): readonly FormatDataSet[] {
  const code = registryCode(tag);
  return FORMAT_DATA_SETS.filter((set) => {
    const resolved = resolveFormatLocale(code, set);
    const language = getLanguage(resolved);
    if (language === undefined) {
      throw new I18nError(`"${code}" formats ${set} as "${resolved}", which is not a registry language`);
    }
    return !language.capabilities[engine][set];
  });
}
