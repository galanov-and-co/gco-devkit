/** The script a language is written in. */
import { getLanguage, getPseudoLocale } from './languages.js';

/** The ISO 15924 script a registry language or pseudo-locale is written in, or `undefined` for any other tag. */
export function scriptOf(code: string): string | undefined {
  return getLanguage(code)?.script ?? getPseudoLocale(code)?.script;
}
