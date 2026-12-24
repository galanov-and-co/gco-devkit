const MAX_LENGTH = 60;
/** What is read at all, so that a huge text costs nothing. */
const MAX_READ = 1_000;

const SPACES = /[\p{Cc}\s]+/gu;
/** They could turn round the rest of the mail's line. */
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;
/** Two or more slashes, as after `https:`. */
const SLASHES = /([/\\]{2,})(?=[^\s/\\])/g;
const AT = /(?<=\S)([@＠﹫])(?=\S)/g;
/** The dot of a name, not of a number: before a letter, or between a letter and a digit. */
const DOT_IN_NAME =
  /(?<=[^\s.])[.․。．｡﹒](?=[\p{Cf}\p{M}]*\p{Alphabetic})|(?<=\p{Alphabetic}\p{M}*)[.․。．｡﹒](?=\p{Nd})/gu;
const IP_ADDRESS = /\p{Nd}+(?:[.․。．｡﹒]\p{Nd}+){3,}/gu;
const DOT = /[.․。．｡﹒]/g;
/** What a reader sees as one letter: a base with its marks, a joined emoji, a flag. */
const LETTER =
  /\p{RI}{2}|\P{M}[\p{M}\p{Emoji_Modifier}]*(?:\u200D\P{M}[\p{M}\p{Emoji_Modifier}]*)*|\p{M}+/gu;

/**
 * A customer's own text, made fit for a mail: one line of at most 60 characters, in which a mail program finds no web
 * or mail address to turn into a link. It doesn't escape HTML.
 */
export function fromCustomer(text: string): string {
  const harmless = text
    .replace(DIRECTION_CONTROLS, '')
    .replace(SPACES, ' ')
    .trim()
    .slice(0, MAX_READ)
    .replace(SLASHES, '$1 ')
    .replace(AT, '$1 ')
    .replace(IP_ADDRESS, (address) => address.replace(DOT, '$& '))
    .replace(DOT_IN_NAME, '$& ');

  let end = 0;
  for (const [letter] of harmless.matchAll(LETTER)) {
    if (end + letter.length > MAX_LENGTH) break;
    end += letter.length;
  }
  // One letter longer than the limit is cut inside, rather than leaving nothing.
  return harmless.slice(0, end || MAX_LENGTH).trimEnd();
}
