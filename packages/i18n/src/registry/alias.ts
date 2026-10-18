/**
 * The registry's language aliases (CLDR's languageAlias), applied to a parsed tag in one place for every reader:
 * the matcher, and `formatDataLanguage` after it.
 */
import { LANGUAGE_ALIASES } from './data.generated.js';
import { parseSubtags } from './subtags.js';
import type { Subtags } from './subtags.js';

/**
 * `subtags` with its language replaced by the alias table's value, the value's subtags read by their shape: a script
 * is four letters, a region two letters or three digits. The tag's own script and region win over the value's, as
 * CLDR's alias rules say. So `sh` is `sr-Latn`, `prs` is `fa` with region `AF`, and `prs-IR` keeps `IR`. A language
 * without an alias is returned as it is.
 */
export function aliasSubtags(subtags: Subtags): Subtags {
  const alias = LANGUAGE_ALIASES[subtags.language];
  const value = alias === undefined ? undefined : parseSubtags(alias);
  if (value === undefined) return subtags;
  return {
    language: value.language,
    script: subtags.script ?? value.script,
    region: subtags.region ?? value.region,
  };
}
