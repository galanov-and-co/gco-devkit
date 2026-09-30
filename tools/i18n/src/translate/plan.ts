/**
 * `plan()`: what a run must do, read from the spec's languages, `en.json`, each catalog and the lock (design §4.4:
 * "computes needed (unit, language) pairs; diffs a lockfile keyed by hash of source + context"). It reads only; a
 * product whose every pair is current plans no model unit, so a second run makes no call.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Entry } from '../lock/format.js';
import { isManual, messageOf, sourceHash } from '../lock/hash.js';
import type { Ready } from '../preflight/index.js';
import type { Product } from '../product.js';
import { isPseudo } from '../sync/output.js';

/** One English unit a model translates. */
export interface Unit {
  readonly key: string;
  readonly english: SourceCatalog[string];
  /** A person's text for the previous English: the `manual` value whose English changed. */
  readonly reference?: string;
}

/**
 * How a language is written: by a model; by a fixed transform of English (the pseudo-locales); or transliterated
 * from another language of the product (decisions.md PD-22).
 */
export type Mode = 'model' | 'pseudo' | 'transliterated';

export interface LanguagePlan {
  readonly tag: string;
  readonly mode: Mode;
  /** The language a transliterated one is derived from. */
  readonly from?: string;
  /** Units to write: by a model, by the pseudo transform, or by transliteration, per the mode. */
  readonly needed: readonly Unit[];
  /** `translate: false` keys whose copy of the English is missing or out of date. */
  readonly copies: readonly string[];
  /** `manual` values whose English is unchanged and that the lock does not yet record as manual. */
  readonly manual: readonly string[];
  /** Catalog keys English no longer has. */
  readonly orphans: readonly string[];
}

export interface PlanOptions {
  /** Plan only these languages. */
  readonly only?: readonly string[];
}

/** The mode of `tag` in a product that ships `languages`. */
export function modeOf(tag: string, languages: readonly string[]): { mode: Mode; from?: string } {
  if (isPseudo(tag)) return { mode: 'pseudo' };
  void languages;
  return { mode: 'model' };
}

/** The entry kind a language's written values carry, by its mode. */
const KIND: Readonly<Record<Mode, Entry['kind']>> = { model: 'model', pseudo: 'pseudo', transliterated: 'transliterated' };

/** Whether `key`'s value must be written again: missing, empty, unrecorded, its English changed, or not yet of the mode's kind. */
function stale(value: TranslationCatalog[string] | undefined, entry: Entry | undefined, context: { hash: string; mode: Mode }): boolean {
  if (value === undefined || messageOf(value).trim() === '' || entry === undefined) return true;
  if (entry.source !== context.hash || entry.kind !== KIND[context.mode]) return true;
  return context.mode === 'model' && entry.review === undefined;
}

function languagePlan(tag: string, catalog: TranslationCatalog, ready: Ready): LanguagePlan {
  const { mode, from } = modeOf(tag, ready.languages);
  const entries = ready.lock.entries[tag] ?? {};
  const needed: Unit[] = [];
  const copies: string[] = [];
  const manual: string[] = [];
  for (const [key, english] of Object.entries(ready.en)) {
    const value = catalog[key];
    const entry = entries[key];
    const hash = sourceHash(english);
    if (english['translate'] === false) {
      if (value === undefined || messageOf(value) !== english.message || entry?.kind !== 'copy' || entry.source !== hash) copies.push(key);
      continue;
    }
    if (isManual(value)) {
      const text = messageOf(value as TranslationCatalog[string]);
      if (entry !== undefined && entry.source !== hash) needed.push({ key, english, reference: text });
      else if (entry?.kind !== 'manual') manual.push(key);
      continue;
    }
    if (stale(value, entry, { hash, mode })) needed.push({ key, english });
  }
  const orphans = Object.keys(catalog).filter((key) => !Object.hasOwn(ready.en, key));
  return { tag, mode, ...(from === undefined ? {} : { from }), needed, copies, manual, orphans };
}

/** Every language's plan, in the product's language order; a catalog the preflight let through is an object. */
export function plan(product: Product, ready: Ready, options: PlanOptions = {}): LanguagePlan[] {
  return ready.languages
    .filter((tag) => tag !== 'en' && (options.only === undefined || options.only.includes(tag)))
    .map((tag) => languagePlan(tag, product.catalogs.get(tag) as TranslationCatalog, ready));
}
