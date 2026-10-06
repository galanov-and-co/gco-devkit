/**
 * Uzbek Latin to Cyrillic (decisions.md PD-22), with the context rules the letter table alone gets wrong:
 *
 * - `oʻ` and `gʻ` are `ў` and `ғ`, whichever apostrophe is typed (ʻ ʼ ‘ ’ ` or '); another apostrophe after a letter
 *   is the tutuq belgisi, `ъ`;
 * - `sh` and `ch` are `ш` and `ч`;
 * - `yo`, `yu`, `ya` and `ye` are `ё`, `ю`, `я` and `е`, except `y` before `oʻ` (`yoʻl`, `йўл`);
 * - `ts` is `ц` at the start of a word, after a consonant (`tsement`, `kontsert`) and before `i` and `y` or a vowel
 *   (`deklaratsiya`, `revolyutsion`), `тс` after a vowel otherwise (`ketsa`, `ketsin`);
 * - `e` is `э` at the start of a word and after a vowel (`ekran`, `poeziya`), `е` otherwise;
 * - `ng` is `нг`, letter for letter.
 *
 * The input is raw ICU literal text, where an apostrophe may be doubled (`''`): a doubled one is one apostrophe, and
 * one that quotes a syntax character is left alone. The error rate against native Cyrillic text is the drill's
 * (Phase 12 step 6).
 */
const LETTERS: Readonly<Record<string, string>> = {
  a: 'а', b: 'б', c: 'с', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'ҳ', i: 'и', j: 'ж', k: 'к', l: 'л', m: 'м', n: 'н',
  o: 'о', p: 'п', q: 'қ', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'х', y: 'й', z: 'з',
};
const DIGRAPHS: Readonly<Record<string, string>> = { sh: 'ш', ch: 'ч', yo: 'ё', yu: 'ю', ya: 'я', ye: 'е', ts: 'ц' };
const WITH_APOSTROPHE: Readonly<Record<string, string>> = { o: 'ў', g: 'ғ' };
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);
const APOSTROPHES = new Set(['ʻ', 'ʼ', '‘', '’', '`']);
const SYNTAX = new Set(['{', '}', '#', '<', '>', '|']);

/** The table, for the transliteration's identity (a table change retranslates by hash). */
export const UZ_TABLE: Readonly<Record<string, unknown>> = { letters: LETTERS, digraphs: DIGRAPHS, apostrophe: WITH_APOSTROPHE, rules: 2 };

/** The length of the apostrophe at `i` in raw ICU text, or 0. */
function apostropheAt(text: string, i: number): number {
  const ch = text[i];
  if (ch === undefined) return 0;
  if (APOSTROPHES.has(ch)) return 1;
  if (ch !== "'") return 0;
  if (text[i + 1] === "'") return 2;
  return SYNTAX.has(text[i + 1] ?? '') ? 0 : 1;
}

const cased = (cyrillic: string, upper: boolean): string => (upper ? cyrillic.toUpperCase() : cyrillic);
const isLetter = (ch: string | undefined): boolean => ch !== undefined && /\p{L}/u.test(ch);

/** `text` in Uzbek Cyrillic. */
export function uzbekToCyrillic(text: string): string {
  let out = '';
  /** The previous Latin letter, lower case, or undefined at the start of a word. */
  let previous: string | undefined;
  for (let i = 0; i < text.length; ) {
    const ch = text[i] as string;
    const lower = ch.toLowerCase();
    const upper = ch !== lower;
    const next = text[i + 1]?.toLowerCase();
    const apostrophe = apostropheAt(text, i + 1);
    if (WITH_APOSTROPHE[lower] !== undefined && apostrophe > 0) {
      out += cased(WITH_APOSTROPHE[lower] as string, upper);
      previous = lower;
      i += 1 + apostrophe;
      continue;
    }
    const pair = next === undefined ? undefined : `${lower}${next}`;
    const beforeOApostrophe = lower === 'y' && next === 'o' && apostropheAt(text, i + 2) > 0;
    const after = text.slice(i + 2, i + 4).toLowerCase();
    const loanTsi = after[0] === 'i' && (after[1] === 'y' || VOWELS.has(after[1] ?? ''));
    const tsAfterVowel = pair === 'ts' && previous !== undefined && VOWELS.has(previous) && !loanTsi;
    if (pair !== undefined && DIGRAPHS[pair] !== undefined && !beforeOApostrophe && !tsAfterVowel) {
      out += cased(DIGRAPHS[pair] as string, upper);
      previous = next;
      i += 2;
      continue;
    }
    if (lower === 'e') {
      out += cased(previous === undefined || VOWELS.has(previous) ? 'э' : 'е', upper);
      previous = lower;
      i += 1;
      continue;
    }
    const own = apostropheAt(text, i);
    if (own > 0) {
      out += isLetter(text[i - 1]) ? 'ъ' : text.slice(i, i + own);
      i += own;
      continue;
    }
    const letter = LETTERS[lower];
    out += letter === undefined ? ch : cased(letter, upper);
    previous = letter === undefined && !isLetter(ch) ? undefined : lower;
    i += 1;
  }
  return out;
}
