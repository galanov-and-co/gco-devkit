/**
 * Language-ID on Tiers 2–3: a language's written translations of at least 30 characters without the product's `keep`
 * terms, pooled into passages of at least 60 characters, each labelled by GlotLID and compared with the language's
 * accepted labels (the registry's `glotlidAccepted`). A language the registry marks `lid: off` is not labelled, nor is
 * Tier 0 or 1.
 */
import { getLanguage } from '@galanov-and-co/i18n/registry';

export interface Label {
  readonly label: string;
  readonly p: number;
}

/** A language identifier: the GlotLID runtime, or a test's fake. */
export interface LanguageId {
  /** The top label of each text; `tag` is the language they are meant to be in, which GlotLID never reads. */
  label(texts: readonly string[], tag: string): Promise<Label[]>;
  close(): Promise<void>;
}

/** Whether `tag`'s translations are labelled: Tiers 2–3 with `lid: on`. */
export function labelled(tag: string): boolean {
  const language = getLanguage(tag);
  return language !== undefined && language.tier >= 2 && language.lid === 'on';
}

/** The labels a passage of `tag` may carry: the registry's accepted labels (its seed label until the drill measured them). */
export function acceptedLabels(tag: string): readonly string[] {
  const language = getLanguage(tag);
  return language === undefined ? [] : acceptedOf(language);
}

/**
 * A registry language's accepted labels, or its seed label alone where the registry carries none: `glotlidAccepted`
 * is new in `@galanov-and-co/i18n` 2.10, and an older or hand-edited registry may carry none.
 */
export const acceptedOf = (language: { readonly glotlid: string; readonly glotlidAccepted?: readonly string[] | undefined }): readonly string[] =>
  language.glotlidAccepted ?? [language.glotlid];

/** The minimum passage length, in code points. */
export const PASSAGE = 60;

/**
 * The minimum length, in code points, of a value language-ID reads: the drill's shortest native sentence
 * (`drill/native-text.ts`), on which the accepted labels were measured. A label of a few words says little, and pooled
 * with others like it, it makes a passage of no sentence at all.
 */
export const SENTENCE = 30;

/**
 * What language-ID reads of a value's literal text: the text without the product's `keep` terms (names written the same
 * in every language, so not the language's text), its whitespace collapsed; empty under `SENTENCE` code points.
 */
export function readText(text: string, keep: readonly string[]): string {
  let rest = text;
  for (const term of [...keep].sort((a, b) => b.length - a.length)) if (term !== '') rest = rest.split(term).join(' ');
  rest = rest.replace(/\s+/g, ' ').trim();
  return [...rest].length < SENTENCE ? '' : rest;
}

export interface Passage {
  readonly keys: readonly string[];
  readonly text: string;
}

/**
 * `values` (key and literal text, in catalog order) pooled into passages of at least `PASSAGE` code points; a short
 * remainder joins the last passage. Values holding fewer than `PASSAGE` code points in all make no passage: a label
 * of a few words says little, and the drill's accepted labels are measured on sentences.
 */
export function passages(values: readonly { readonly key: string; readonly text: string }[]): Passage[] {
  const out: { keys: string[]; text: string }[] = [];
  let current: { keys: string[]; text: string } = { keys: [], text: '' };
  for (const { key, text } of values) {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (trimmed === '') continue;
    current.keys.push(key);
    current.text = current.text === '' ? trimmed : `${current.text} ${trimmed}`;
    if ([...current.text].length >= PASSAGE) {
      out.push(current);
      current = { keys: [], text: '' };
    }
  }
  const last = out.at(-1);
  if (current.keys.length > 0 && last !== undefined) {
    last.keys.push(...current.keys);
    last.text = `${last.text} ${current.text}`;
  }
  return out;
}

/** A passage `lid` labelled outside `tag`'s accepted labels, with the label it read. */
export interface Mislabelled {
  readonly passage: Passage;
  readonly label: string;
}

/** Labels each passage; returns those outside `tag`'s accepted labels. */
export async function mislabelled(lid: LanguageId, tag: string, pooled: readonly Passage[]): Promise<Mislabelled[]> {
  if (pooled.length === 0) return [];
  const accepted = acceptedLabels(tag);
  const labels = await lid.label(pooled.map((p) => p.text), tag);
  return pooled.flatMap((passage, i) => {
    const label = labels[i]?.label ?? 'none';
    return accepted.includes(label) ? [] : [{ passage, label }];
  });
}

/** The corrective note a mislabelled passage's keys are translated again with. */
export const correctiveNote = (tag: string, label: string): string =>
  `A language identifier read this text as ${label}, not ${acceptedLabels(tag).join(' or ')}: write it in ${getLanguage(tag)?.name ?? tag} (${tag}), not a related language.`;
