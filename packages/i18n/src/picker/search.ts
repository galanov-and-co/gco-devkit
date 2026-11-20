/**
 * The picker's search: one ranking for the browser module and the mobile sheet. It touches no browser global, so it
 * runs anywhere, Hermes included.
 */

/** A row as search reads it: the tag, the own name and the page-language name. */
export interface SearchRow {
  readonly tag: string;
  readonly own: string;
  readonly name: string;
}

/**
 * Lower-cased, NFD-normalized and stripped of U+0300–U+036F only: Latin accents fold, while Indic and other scripts'
 * marks, which carry meaning, stay.
 */
export const fold = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** A letter, mark or digit: a match right after one is inside a word. */
const WORD = /[\p{L}\p{M}\p{N}]/u;

/**
 * The rows matching `query`, ranked: those with a word starting with the query first, then those containing it, each
 * group in the order given. A row's text is its own name, its page-language name and its tag. An empty query returns
 * every row in order.
 */
export function searchLanguages<R extends SearchRow>(rows: readonly R[], query: string): R[] {
  const q = fold(query.trim());
  const starts: R[] = [];
  const contains: R[] = [];
  for (const row of rows) {
    const text = fold(`${row.own} ${row.name} ${row.tag}`);
    let at = text.indexOf(q);
    if (at < 0) continue;
    while (at > 0 && WORD.test(text.charAt(at - 1))) at = text.indexOf(q, at + 1);
    (at < 0 ? contains : starts).push(row);
  }
  return [...starts, ...contains];
}
