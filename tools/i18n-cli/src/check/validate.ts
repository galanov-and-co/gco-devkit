/**
 * The validators `check` adds to the compiler's (placeholders, plural categories, balanced tags come from `./build`):
 * `maxLength`, script, identical-to-English and `keep` terms.
 */
import { PSEUDO_SENTINEL } from '@galanov-and-co/i18n/build';
import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';

const FIRST_FORMAT_TYPE = 4;
const POUND = 0;

/** The literal text of a compiled message: every string outside arguments, tags entered, every branch read. */
export function textOf(message: unknown): string {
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

/** A stretch of a message's literal text: the language's `own`, or what never counts as its letters. */
export interface Part {
  readonly text: string;
  readonly own: boolean;
}

/**
 * `text` cut at what never counts as a language's own letters (decisions.md PD-21): the `keep` terms, then URLs and
 * email addresses in what is left. The script check reads the `own` parts and `translate`'s look-alike fold rewrites
 * them, so neither sees what the other exempts.
 */
export function parts(text: string, keep: readonly string[]): Part[] {
  let all: Part[] = [{ text, own: true }];
  const cut = (split: (own: string) => Part[]): void => {
    all = all.flatMap((part) => (part.own ? split(part.text) : [part]));
  };
  for (const term of keep) {
    if (term !== '') cut((own) => own.split(term).flatMap((rest, i) => (i === 0 ? [{ text: rest, own: true }] : [{ text: term, own: false }, { text: rest, own: true }])));
  }
  for (const pattern of [URL, EMAIL]) {
    cut((own) => {
      const found: Part[] = [];
      let at = 0;
      for (const match of own.matchAll(pattern)) {
        found.push({ text: own.slice(at, match.index), own: true }, { text: match[0], own: false });
        at = match.index + match[0].length;
      }
      return [...found, { text: own.slice(at), own: true }];
    });
  }
  return all;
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
  const found = foreignLetter(script).exec(parts(text, keep).map((part) => (part.own ? part.text : ' ')).join(''));
  return found === null ? undefined : `has "${found[0]}", which is not ${script} script`;
}

/** Whether `english`'s key lets a reviewed translation equal the English (`identicalAllowed`, gco-devkit#1580). */
export const identicalAllowed = (english: Readonly<Record<string, unknown>>): boolean => english['identicalAllowed'] === true;

export const hasLetters = (text: string): boolean => /\p{L}/u.test(text);

export const codePoints = (text: string): number => [...text].length;
