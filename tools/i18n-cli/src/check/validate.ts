/**
 * The validators `check` adds to the compiler's (placeholders, plural categories, balanced tags come from `./build`):
 * `maxLength`, script, identical-to-English and `keep` terms.
 */
import { PSEUDO_SENTINEL } from '@galanov-and-co/i18n/build';
import type { CompiledMessage } from '@galanov-and-co/i18n/build';
import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';

const FIRST_FORMAT_TYPE = 4;
const POUND = 0;

/** The literal text of a compiled message: every string outside arguments, tags entered, every branch read. */
export function textOf(message: CompiledMessage | unknown): string {
  if (typeof message === 'string') return message;
  const parts: string[] = [];
  const visit = (n: unknown): void => {
    if (typeof n === 'string') parts.push(n);
    if (!Array.isArray(n)) return;
    const tag = n.length > 1 && (typeof n[1] !== 'number' || n[1] === POUND);
    if (tag) n.slice(1).forEach(visit);
    else if (typeof n[1] === 'number' && n[1] < FIRST_FORMAT_TYPE) {
      for (const branch of Object.values(n[2] as Record<string, unknown>)) visitList(branch);
    }
  };
  const visitList = (b: unknown): void => (Array.isArray(b) ? b.forEach(visit) : visit(b));
  visitList(message);
  return parts.join(' ');
}

/** ISO 15924 codes the Unicode Script property names differently: a writing system of several scripts. */
const COMPOSITE: Readonly<Record<string, readonly string[]>> = {
  Jpan: ['Hani', 'Hira', 'Kana'],
  Kore: ['Hang', 'Hani'],
  Hans: ['Hani'],
  Hant: ['Hani'],
};

const SCRIPTS = new Map<string, RegExp>();

/** A letter or mark outside `script` and outside Common and Inherited. */
function foreignLetter(script: string): RegExp {
  let pattern = SCRIPTS.get(script);
  if (pattern === undefined) {
    const allowed = [...(COMPOSITE[script] ?? [script]), 'Zyyy', 'Zinh'].map((s) => `\\p{Script=${s}}`).join('');
    pattern = new RegExp(`(?![${allowed}])[\\p{L}\\p{M}]`, 'u');
    SCRIPTS.set(script, pattern);
  }
  return pattern;
}

/** What never counts as a language's own letters (decisions.md PD-21): URLs, email addresses. */
const URL = /\b(?:https?:\/\/|www\.)\S+/giu;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/gu;

export function stripKeep(text: string, keep: readonly string[]): string {
  let stripped = text;
  for (const term of keep) stripped = stripped.split(term).join(' ');
  return stripped;
}

export const scriptOf = (tag: string): string | undefined => getLanguage(tag)?.script ?? getPseudoLocale(tag)?.script;

/**
 * The script problem: the pseudo-locales' sentinel in a real language's text; or letters left after stripping
 * placeholders, tags, keep terms, URLs and email addresses (digits and punctuation are not letters) that are neither
 * the registry's script for `tag` nor Common or Inherited.
 */
export function scriptProblem(text: string, tag: string, keep: readonly string[]): string | undefined {
  if (getPseudoLocale(tag) === undefined && text.includes(PSEUDO_SENTINEL)) {
    return 'has the pseudo-locale sentinel (U+2063 U+2063), which only en-XA and ar-XB text carries';
  }
  const script = scriptOf(tag);
  if (script === undefined) return undefined;
  const found = foreignLetter(script).exec(stripKeep(text, keep).replace(URL, ' ').replace(EMAIL, ' '));
  return found === null ? undefined : `has "${found[0]}", which is not ${script} script`;
}

/**
 * Per registry script, the letters of another script a model writes for one of its own that looks the same: Latin
 * æ (U+00E6) for the Cyrillic ӕ (U+04D5) that CLDR's Ossetian alphabet has.
 */
const LOOKALIKES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Cyrl: { æ: 'ӕ', Æ: 'Ӕ' },
};

/** `text` with each look-alike letter outside the `keep` terms written as the letter of `tag`'s script. */
export function foldLookalikes(text: string, tag: string, keep: readonly string[]): string {
  const table = LOOKALIKES[scriptOf(tag) ?? ''];
  if (table === undefined) return text;
  const terms = keep.filter((term) => term !== '');
  const parts = terms.reduce<string[]>((all, term) => all.flatMap((part) => (terms.includes(part) ? [part] : part.split(term).flatMap((rest, i) => (i === 0 ? [rest] : [term, rest])))), [text]);
  return parts.map((part) => (terms.includes(part) ? part : [...part].map((letter) => table[letter] ?? letter).join(''))).join('');
}

export const hasLetters = (text: string): boolean => /\p{L}/u.test(text);

export const codePoints = (text: string): number => [...text].length;
