/** What the message transform (`src/build/pseudo.ts`) and the plain-text one share: the characters and the marks. */

/** Two U+2063 INVISIBLE SEPARATOR characters: invisible, so layout tests are unaffected. */
export const PSEUDO_SENTINEL = '\u2063\u2063';

export type PseudoTag = 'en-XA' | 'ar-XB';

/** Each ASCII letter with its accented form. */
export const ACCENTED: Readonly<Record<string, string>> = Object.fromEntries(
  [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((ch, i) => [
    ch,
    [...'åƀçðéƒĝĥîĵķļɱñöþǫŕšţûṽŵẋýžÅƁÇÐÉƑĜĤÎĴĶĻṀÑÖÞǪŔŠŢÛṼŴẊÝŽ'][i]!,
  ]),
);
/** Each bracket with its mirrored form. */
export const MIRRORED: Readonly<Record<string, string>> = { '(': ')', ')': '(', '[': ']', ']': '[' };
const PADDING = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen'.split(' ');
const RLM = '\u200F';
const RLO = '\u202E';
const PDF = '\u202C';

/** `body` in brackets, padded by about 30% of the `letters` it accents. */
export function bracketAndPad(body: string, letters: number): string {
  const words: string[] = [];
  for (let length = 0, i = 0; length < Math.ceil(letters * 0.3); i += 1) {
    const word = PADDING[i % PADDING.length]!;
    words.push(word);
    length += word.length + 1;
  }
  return `${PSEUDO_SENTINEL}[${body}${words.length === 0 ? '' : ` ${words.join(' ')}`}]`;
}

/** One run of text, forced right to left. */
export function forceRightToLeft(run: string): string {
  return `${RLO}${run}${PDF}`;
}

/** A whole text of forced runs, between right-to-left marks. */
export function markRightToLeft(body: string): string {
  return `${PSEUDO_SENTINEL}${RLM}${body}${RLM}`;
}
