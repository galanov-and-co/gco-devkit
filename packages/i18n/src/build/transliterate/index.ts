/**
 * The transliterated locales (decisions.md PD-22): a language the registry derives from another of the product's by
 * a fixed table, never by a model, so it is not reviewed. Placeholders, tags, ICU structure, URLs, email addresses
 * and `keep` terms are protected; only literal text changes.
 */
import { createHash } from 'node:crypto';

import { rewriteLiterals, rewriteUnprotected } from '../literals.js';
import { SR_TABLE, serbianToLatin } from './sr.js';
import { UZ_TABLE, uzbekToCyrillic } from './uz.js';

/** Each transliterated locale, with the language it is derived from. */
export const TRANSLITERATED: Readonly<Record<string, string>> = Object.freeze({ 'sr-Latn': 'sr', 'uz-Cyrl': 'uz' });

const TABLES: Readonly<Record<string, { readonly table: unknown; readonly convert: (text: string) => string }>> = {
  'sr-Latn': { table: SR_TABLE, convert: serbianToLatin },
  'uz-Cyrl': { table: UZ_TABLE, convert: uzbekToCyrillic },
};

export interface TransliterateOptions {
  /** Terms left as they are (the spec's `keep`). */
  readonly keep?: readonly string[];
}

function tableOf(tag: string): (typeof TABLES)[string] {
  const found = TABLES[tag];
  if (found === undefined) throw new Error(`"${tag}" is not a transliterated locale (${Object.keys(TABLES).join(', ')})`);
  return found;
}

/**
 * `message`, in the language `TRANSLITERATED[tag]` names, written in `tag`'s script.
 * @throws when `tag` is not a transliterated locale, or `message` is not valid ICU.
 */
export function transliterate(message: string, tag: string, options: TransliterateOptions = {}): string {
  const { convert } = tableOf(tag);
  return rewriteLiterals(message, (text) => rewriteUnprotected(text, options.keep ?? [], convert));
}

/** A digest of `tag`'s table and rules: a value written under another identity is written again. */
export function transliterationId(tag: string): string {
  return createHash('sha256').update(JSON.stringify(tableOf(tag).table)).digest('base64url').slice(0, 16);
}
