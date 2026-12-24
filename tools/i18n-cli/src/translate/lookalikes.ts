/**
 * The look-alike fold: a letter of another script that a model writes for one of the language's own that looks the
 * same is written as the language's own before the validators read the message. It runs on a model's answer in
 * `translate` alone: `check` and a `manual` value keep the script check's refusal.
 */
import { rewriteLiterals } from '@galanov-and-co/i18n/build';

import { parts } from '../check/validate.js';

/**
 * Per language, the foreign letter and the language's own. A language is listed only when its alphabet has the own
 * letter: Ossetian's has Cyrillic ӕ (U+04D5, U+04D4), which CLDR's `os` data writes, and models write Latin æ
 * (U+00E6, U+00C6) for it.
 */
const LOOKALIKES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  os: { æ: 'ӕ', Æ: 'Ӕ' },
};

export interface Folded {
  readonly message: string;
  /** How many letters were rewritten. */
  readonly letters: number;
}

/**
 * `message` with each of `tag`'s look-alike letters in its literal text written as the language's own. Placeholders,
 * tags and ICU structure are not literal text, and the `keep` terms, URLs and email addresses in it stay as they are
 * (`parts`, which the script check reads the same way). A language with no entry, and a message that is not valid
 * ICU, come back unchanged.
 *
 * The exemptions are the script check's, with its limits. An email address is its ASCII part: a look-alike letter
 * before that part is folded (`æme@example.invalid` becomes `ӕme@example.invalid`). A URL ends where its stretch of literal text ends, so
 * the tail a placeholder splits off is folded (`https://example.invalid/{id}/æ`). A `keep` term is found as the literal text
 * spells it, so one whose apostrophe ICU doubles is folded, and the keep-term check then refuses the message.
 */
export function foldLookalikes(message: string, tag: string, keep: readonly string[]): Folded {
  const table = Object.hasOwn(LOOKALIKES, tag) ? LOOKALIKES[tag] : undefined;
  if (table === undefined) return { message, letters: 0 };
  let letters = 0;
  const own = (text: string): string =>
    [...text]
      .map((letter) => {
        if (!Object.hasOwn(table, letter)) return letter;
        letters += 1;
        return table[letter]!;
      })
      .join('');
  try {
    const folded = rewriteLiterals(message, (literal) => parts(literal, keep).map((part) => (part.own ? own(part.text) : part.text)).join(''));
    return { message: folded, letters };
  } catch {
    return { message, letters: 0 };
  }
}
