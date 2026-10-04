/**
 * The languages written without a model (design §4.4): the pseudo-locales by their fixed transform (`./build`'s
 * `pseudoLocalize`) and the transliterated locales from their source language's values (`transliterate`,
 * decisions.md PD-22), recorded with kind `pseudo` or `transliterated`, which count as reviewed. A transliterated
 * entry records `derived`, the hash of the table and source value it came from.
 */
import { pseudoLocalize, transliterate } from '@galanov-and-co/i18n/build';
import type { PseudoTag, SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { sourceHash, valueHash } from '../lock/hash.js';
import { derivedHash } from './plan.js';
import type { LanguagePlan } from './plan.js';

export interface TransformContext {
  readonly en: SourceCatalog;
  readonly lock: Lock;
  readonly keep: readonly string[];
}

/** Writes `language`'s needed units into `catalog` and the lock by its transform; returns how many. */
export function transform(context: TransformContext, language: LanguagePlan, catalog: Record<string, TranslationCatalog[string]>): number {
  const entries = (context.lock.entries[language.tag] ??= {});
  const { tag } = language;
  for (const { key, english, source } of language.needed) {
    const hashes = { source: sourceHash(english) };
    if (language.mode === 'transliterated' && source !== undefined) {
      const message = transliterate(source, tag, { keep: context.keep });
      catalog[key] = message;
      entries[key] = { ...hashes, value: valueHash(message), kind: 'transliterated', derived: derivedHash(tag, source) };
    } else {
      const message = pseudoLocalize(english.message, tag as PseudoTag, { keep: context.keep });
      catalog[key] = message;
      entries[key] = { ...hashes, value: valueHash(message), kind: 'pseudo' };
    }
  }
  return language.needed.length;
}
