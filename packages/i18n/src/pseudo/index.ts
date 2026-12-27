/**
 * The `./pseudo` entry point: plain text as a pseudo-locale shows it, for a page that converts text it has already
 * rendered. It carries no message parser; `pseudoLocalize` in `./build` converts catalog messages.
 */
import { ACCENTED, MIRRORED, bracketAndPad, forceRightToLeft, markRightToLeft } from './transform.js';
import type { PseudoTag } from './transform.js';

export type { PseudoTag } from './transform.js';

/** `text` as `tag`'s pseudo text. Every character is text: `{`, `<` and `'` mean nothing else here. */
export function pseudoText(text: string, tag: PseudoTag): string {
  const characters = [...text];
  if (tag === 'ar-XB') return markRightToLeft(forceRightToLeft(characters.map((ch) => MIRRORED[ch] ?? ch).join('')));
  const letters = characters.filter((ch) => ACCENTED[ch] !== undefined).length;
  return bracketAndPad(characters.map((ch) => ACCENTED[ch] ?? ch).join(''), letters);
}
