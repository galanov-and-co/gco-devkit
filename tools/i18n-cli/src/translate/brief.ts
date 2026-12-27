/**
 * The brief every translate call carries: the fixed instructions, the product's
 * `i18n/brief.md`, the language as the registry describes it, the `keep` terms, the language's current catalog,
 * the English of the batch's features for context, each unit with its English, context, `maxLength`, placeholder
 * meanings and tone, and the answer's JSON shape. The review prompt (review.ts) opens with the same brief. A unit a
 * run was told to translate again with a remark (`--keys` with `--note`) carries the translation it replaces and
 * that remark, in both prompts.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';

import { messageOf } from '../lock/hash.js';
import { featureOf } from './batch.js';
import type { Item } from './client.js';
import { isCopied } from './copies.js';
import type { Unit } from './plan.js';

/** What a brief is built from. */
export interface BriefInput {
  readonly language: string;
  /** `i18n/brief.md`. */
  readonly product: string;
  readonly keep: readonly string[];
  /** The language's current values of the keys this call does not ask for, by key. */
  readonly catalog: Readonly<Record<string, string>>;
  /** The other English keys of the batch's features: context, not work. */
  readonly siblings: readonly { readonly key: string; readonly english: string; readonly context: string }[];
}

export const INSTRUCTIONS = [
  'You translate a software product\'s interface text from English. Write as a native copywriter for this product',
  'would: keep the meaning, intent and tone, not English word order or idioms. Never add or drop information.',
  'Keep every placeholder ({name}), every tag (<link>…</link>) and the ICU plural and select structure exactly as',
  'in the English, with the plural categories of the language below. An exact branch (=0, =1) is not a category:',
  'keep every one the English has, in every language. Keep each term listed under "Keep" as written. Stay within',
  'each maxLength, counted in Unicode code points of the text a reader sees.',
].join('\n');

/** The language's plural categories as CLDR gives them, or `other` alone where the registry says so. */
export function pluralCategories(tag: string): string[] {
  if (getLanguage(tag)?.plurals === 'other') return ['other'];
  // `@galanov-and-co/i18n` selects a plural category but does not list a language's categories, which this brief
  // states to the model.
  // eslint-disable-next-line no-restricted-syntax -- the category list of `tag`, not a formatted value
  return new Intl.PluralRules(tag).resolvedOptions().pluralCategories;
}

/** The registry's description of the language. */
export function languageSection(tag: string): string {
  const language = getLanguage(tag);
  const pseudo = getPseudoLocale(tag);
  const name = language === undefined ? tag : `${language.name} (${language.nativeName})`;
  const script = language?.script ?? pseudo?.script ?? 'Latn';
  const direction = (language?.direction ?? pseudo?.direction) === 'rtl' ? 'right-to-left' : 'left-to-right';
  return [
    `Language: ${name}, tag ${tag}, written in ${script} script, ${direction}.`,
    `Plural categories: ${pluralCategories(tag).join(', ')}.`,
    `Typography: follow the language's own conventions for quotation marks, spacing before punctuation, numbers and capitalisation.`,
  ].join('\n');
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** How a unit's `earlier.remark` opens: it is about the translation being replaced, not the one asked for or under review. */
export const EARLIER_REMARK = 'A remark on that earlier translation, which a new one replaces; the new one must not have the fault it names';

/** One unit as the model sees it: only the fields it has. */
export function itemView(item: Item): Record<string, unknown> {
  const { key, english, context, maxLength, placeholders, tone, reference, note, earlier } = item;
  return {
    key,
    english,
    context,
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(placeholders === undefined ? {} : { placeholders }),
    ...(tone === undefined ? {} : { tone }),
    ...(reference === undefined ? {} : { reference: `A native speaker wrote this for the previous English; keep its wording and register where it still fits: ${reference}` }),
    ...(note === undefined ? {} : { note }),
    ...(earlier === undefined ? {} : { earlier: { translation: earlier.translation, remark: `${EARLIER_REMARK}: ${earlier.remark}` } }),
  };
}

/** The brief's shared part: everything but the units and the answer shape. */
export function briefSections(input: BriefInput): string[] {
  const sections = [`# Instructions\n\n${INSTRUCTIONS}`, `# The product\n\n${input.product.trim()}`, `# The language\n\n${languageSection(input.language)}`];
  sections.push(`# Keep\n\n${input.keep.length === 0 ? 'None.' : input.keep.map((t) => `- ${t}`).join('\n')}`);
  const current = Object.keys(input.catalog).length;
  sections.push(
    `# Current translations\n\nKeep their terms and form of address.${current === 0 ? '\n\nNone yet.' : `\n\n${json(input.catalog)}`}`,
  );
  if (input.siblings.length > 0) {
    sections.push(`# Other text of the same screens\n\nEnglish, for context only; do not translate it.\n\n${json(input.siblings)}`);
  }
  return sections;
}

export const TRANSLATE_ANSWER = [
  'Answer with one JSON object and nothing else:',
  '{"verdict": {"value": "native" | "usable" | "cannot", "reason": "…"}, "items": [{"key": "…", "message": "…", "doubt": "…"}]}',
  'One item per key above, the message in ICU MessageFormat. Add "doubt" only when the English is ambiguous. The',
  'verdict says whether you can write this language as a native would ("native"), understandably but not natively',
  '("usable"), or not well enough to ship ("cannot").',
].join('\n');

/** The translate prompt for `items`. */
export function translatePrompt(input: BriefInput, items: readonly Item[]): string {
  return [...briefSections(input), `# Translate\n\n${json(items.map(itemView))}`, `# Answer\n\n${TRANSLATE_ANSWER}`].join('\n\n') + '\n';
}

/** What the run holds when it builds a brief. */
export interface BriefContext {
  readonly en: SourceCatalog;
  readonly product: string;
  readonly keep: readonly string[];
  /** The language's catalog as it stands. */
  readonly catalog: TranslationCatalog;
}

/** A unit as the translator is asked for it. */
export function itemOf(unit: Unit, note?: string): Item {
  const { message, context } = unit.english;
  const extra = unit.english as Record<string, unknown>;
  return {
    key: unit.key,
    english: message,
    context,
    ...(typeof extra['maxLength'] === 'number' ? { maxLength: extra['maxLength'] } : {}),
    ...(typeof extra['placeholders'] === 'object' ? { placeholders: extra['placeholders'] as Record<string, string> } : {}),
    ...(typeof extra['tone'] === 'string' ? { tone: extra['tone'] } : {}),
    ...(unit.reference === undefined ? {} : { reference: unit.reference }),
    ...(note === undefined ? {} : { note }),
    ...(unit.earlier === undefined ? {} : { earlier: unit.earlier }),
  };
}

/** The brief's input for a call on `keys` of `features` in `language`. */
export function briefFor(context: BriefContext, language: string, batch: { keys: readonly string[]; features: readonly string[] }): BriefInput {
  const asked = new Set(batch.keys);
  const catalog: Record<string, string> = {};
  for (const [key, value] of Object.entries(context.catalog)) {
    const message = messageOf(value);
    if (!asked.has(key) && Object.hasOwn(context.en, key) && message.trim() !== '') catalog[key] = message;
  }
  // A copy of the English shows no term and no form of address, so a catalog of copies alone is one not translated yet.
  const translated = Object.keys(catalog).some((key) => !isCopied(context.en[key]));
  const siblings = Object.entries(context.en)
    .filter(([key]) => !asked.has(key) && batch.features.includes(featureOf(key)))
    .map(([key, entry]) => ({ key, english: entry.message, context: entry.context }));
  return { language, product: context.product, keep: context.keep, catalog: translated ? catalog : {}, siblings };
}
