/**
 * Language-ID on Tiers 2–3: a language's written translations, without the product's `keep` terms, pooled into
 * passages of at least 60 characters, each labelled by GlotLID and compared with the language's accepted labels (the
 * registry's `glotlidAccepted`). A passage pooled only from values under 30 characters fails only when it reads as
 * English. A language the registry marks `lid: off` is not labelled, nor is Tier 0 or 1.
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
 * A value under this many code points (without the keep terms) is short: a label or title of a few words. A passage
 * pooled only from short values fails only when GlotLID reads it as English, the source language (`SOURCE`). On a
 * product's 98 catalogs such passages caught every pooled English value under every language's tag (13 of 13), and
 * their other failures (9 of about 640 passages) were all labels of a close sibling language, such as `hin_Deva` for
 * bho and mai or `tsn_Latn` for st. 30 is the drill's shortest native sentence (`drill/native-text.ts`), not a
 * measured edge of GlotLID's accuracy.
 */
export const SENTENCE = 30;

/** The label prefix of the source language, English: what an untranslated value reads as. */
export const SOURCE = 'eng_';

/** Whether a value language-ID reads is short (under `SENTENCE` code points). */
export const isShort = (text: string): boolean => [...text].length < SENTENCE;

/**
 * What language-ID reads of a value's literal text: the text without the product's `keep` terms (names written the same
 * in every language, so not the language's text), its whitespace collapsed.
 */
export function readText(text: string, keep: readonly string[]): string {
  let rest = text;
  for (const term of [...keep].sort((a, b) => b.length - a.length)) if (term !== '') rest = rest.split(term).join(' ');
  return rest.replace(/\s+/g, ' ').trim();
}

export interface Passage {
  readonly keys: readonly string[];
  readonly text: string;
  /** Pooled only from short values (`isShort`): it fails only when read as English. */
  readonly short: boolean;
}

/** `values` joined into one passage, whatever their length. */
export function passageOf(values: readonly { readonly key: string; readonly text: string }[]): Passage {
  const read = values.map((v) => ({ key: v.key, text: v.text.replace(/\s+/g, ' ').trim() })).filter((v) => v.text !== '');
  return { keys: read.map((v) => v.key), text: read.map((v) => v.text).join(' '), short: read.every((v) => isShort(v.text)) };
}

/**
 * `values` (key and literal text, in catalog order) pooled into passages of at least `PASSAGE` code points; a short
 * remainder joins the last passage. Values holding fewer than `PASSAGE` code points in all make no passage.
 */
export function passages(values: readonly { readonly key: string; readonly text: string }[]): Passage[] {
  const groups: { key: string; text: string }[][] = [];
  let current: { key: string; text: string }[] = [];
  for (const { key, text } of values) {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (trimmed === '') continue;
    current.push({ key, text: trimmed });
    if ([...passageOf(current).text].length >= PASSAGE) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0 && groups.length > 0) groups.at(-1)!.push(...current);
  return groups.map(passageOf);
}

/**
 * Whether `label` fails `passage`: outside the `accepted` labels, and for a short passage also English (`SOURCE`).
 */
export function fails(passage: Passage, label: string, accepted: readonly string[]): boolean {
  return !accepted.includes(label) && (!passage.short || label.startsWith(SOURCE));
}

/** A passage that failed language-ID (`fails`), with the label it read. */
export interface Mislabelled {
  readonly passage: Passage;
  readonly label: string;
}

/** Labels each passage; returns those that fail (`fails`). */
export async function mislabelled(lid: LanguageId, tag: string, pooled: readonly Passage[]): Promise<Mislabelled[]> {
  if (pooled.length === 0) return [];
  const accepted = acceptedLabels(tag);
  const labels = await lid.label(pooled.map((p) => p.text), tag);
  return pooled.flatMap((passage, i) => {
    const label = labels[i]?.label ?? 'none';
    return fails(passage, label, accepted) ? [{ passage, label }] : [];
  });
}

/** The corrective note a mislabelled passage's keys are translated again with. */
export const correctiveNote = (tag: string, label: string): string =>
  `A language identifier read this text as ${label}, not ${acceptedLabels(tag).join(' or ')}: write it in ${getLanguage(tag)?.name ?? tag} (${tag}), not a related language.`;
