/**
 * The pseudo-locale sweep's coverage judgement (`i18n-sweep.e2e.test.ts`): which of the strings read from a page
 * are not pseudo-localized. It imports nothing, so it can be tested without a browser.
 */

export interface Locus {
  readonly kind: 'text' | 'attribute' | 'title' | 'meta' | 'json-ld';
  readonly where: string;
  readonly value: string;
}

/**
 * The innermost pseudo-localized message, so that a message nested in another, through an argument, is removed
 * first: `en-XA`'s sentinel and bracket pair, or `ar-XB`'s sentinel and right-to-left marks, around everything the
 * message rendered, its arguments included.
 */
const INNERMOST_RUN =
  /\u2063\u2063(?:\[(?:(?!\u2063\u2063)[^\]])*\]|\u200f(?:(?!\u2063\u2063)[^\u200f])*\u200f)/gu;

/**
 * `text` with every pseudo-localized message replaced by a space, innermost first, and how many there were. The
 * grammar is the one `pseudoLocalize` (`@galanov-and-co/i18n/build`) emits: `ar-XB` forces each literal run right to
 * left on its own, so a message that opens with an argument (`{count, plural, …}`) has no override after its first
 * mark, and only the marks bound the message.
 */
export function withoutPseudoRuns(text: string): { rest: string; runs: number } {
  let rest = text;
  let runs = 0;
  for (let before = ''; before !== rest;) {
    before = rest;
    rest = rest.replace(INNERMOST_RUN, () => {
      runs += 1;
      return ' ';
    });
  }
  return { rest, runs };
}

/** The English catalog words `text` shows outside every pseudo-localized message. */
export function englishOutsidePseudo(text: string, words: readonly string[]): string[] {
  const { rest } = withoutPseudoRuns(text);
  return words.filter((word) => new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'u').test(rest));
}

/**
 * A meta or JSON-LD value that is exactly the unreplaced description token: copy nobody has written yet. Its
 * key is `"translate": false` in `i18n/en.json`, so the pseudo-locales hold the token as it stands, and
 * `gco-doctor` is the gate that reports it. Once it is replaced, the copy must be pseudo-localized like any
 * other; no other scaffold token is excused.
 */
const UNWRITTEN = '__PLACEHOLDER_SITE_DESCRIPTION__';
const unwritten = (locus: Locus): boolean =>
  (locus.kind === 'meta' || locus.kind === 'json-ld') && locus.value === UNWRITTEN;

/**
 * The loci with a letter left once every pseudo-localized run and the site name are removed, the unwritten
 * description aside.
 */
export function uncovered(loci: readonly Locus[], siteName: string): string[] {
  const name = new RegExp(
    `(?<!\\p{L})${siteName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`,
    'gu',
  );
  return loci.flatMap((locus) => {
    if (unwritten(locus)) return [];
    const rest = withoutPseudoRuns(locus.value).rest.replace(name, ' ');
    return /\p{L}/u.test(rest) ? [`${locus.where}: ${JSON.stringify(locus.value)}`] : [];
  });
}

/** `text` with each run of white space one space, trimmed: how a text node and a message are compared. */
const collapsed = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Stands for a simple argument while a message's pattern is built; never in a catalog's text. */
const ARGUMENT = '\u0000';

/**
 * Each compiled source message as a pattern a whole text node must match: its literal text, white space collapsed,
 * with each simple argument (`{name}`) any non-empty run. A message with a plural, select or formatted argument has
 * no pattern, nor one with no letter, so neither can be recognised (`leakedMessages`).
 */
export function messagePatterns(catalog: Readonly<Record<string, unknown>>): RegExp[] {
  return Object.values(catalog).flatMap((message) => {
    const parts: unknown[] =
      typeof message === 'string' ? [message] : Array.isArray(message) ? message : [];
    let text = '';
    for (const part of parts) {
      if (typeof part === 'string') text += part;
      else if (Array.isArray(part) && part.length === 1 && typeof part[0] === 'string')
        text += ARGUMENT;
      else return [];
    }
    const literal = collapsed(text);
    if (!/\p{L}/u.test(literal.replaceAll(ARGUMENT, ''))) return [];
    const source = literal
      .split(ARGUMENT)
      .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.+?');
    return [new RegExp(`^${source}$`, 'u')];
  });
}

/**
 * The texts that are, whole, a source catalog message (`messagePatterns`): copy shown under another language's
 * `lang`, which the coverage judgement and the English-word check skip. A content text, such as a story's line,
 * holds words of a message but is not one.
 */
export function leakedMessages(texts: readonly string[], patterns: readonly RegExp[]): string[] {
  return texts.map(collapsed).filter((text) => patterns.some((pattern) => pattern.test(text)));
}
