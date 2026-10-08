/**
 * The languages written without a model (design §4.4): the pseudo-locales by their fixed transform (`./build`'s
 * `pseudoLocalize`) and the transliterated locales from their source language's values (`transliterate`,
 * decisions.md PD-22), recorded with kind `pseudo` or `transliterated`, which count as reviewed. A transliterated
 * entry records `derived`, the hash of the table and source value it came from.
 */
import { pseudoLocalize, transliterate } from '@galanov-and-co/i18n/build';
import type { PseudoTag, SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { isManual, messageOf, sourceHash, valueHash } from '../lock/hash.js';
import { derivedHash } from './plan.js';
import type { LanguagePlan } from './plan.js';

export interface TransformContext {
  readonly en: SourceCatalog;
  readonly lock: Lock;
  readonly keep: readonly string[];
}

/** Whether `held`, a catalog's value, is `message` as a run writes it: a person's value replaced by the same text loses its `manual` mark, which is a write. */
export const holds = (held: TranslationCatalog[string] | undefined, message: string): boolean => held !== undefined && !isManual(held) && messageOf(held) === message;

/**
 * Writes `language`'s needed units into `catalog` and the lock by its transform; returns how many values differ from
 * the one the catalog held, and the keys whose value is the one it held.
 */
export function transform(context: TransformContext, language: LanguagePlan, catalog: Record<string, TranslationCatalog[string]>): { written: number; unchanged: string[] } {
  const entries = (context.lock.entries[language.tag] ??= {});
  const { tag } = language;
  const unchanged: string[] = [];
  const put = (key: string, message: string): void => {
    if (holds(catalog[key], message)) unchanged.push(key);
    catalog[key] = message;
  };
  for (const { key, english, source } of language.needed) {
    const hashes = { source: sourceHash(english) };
    if (language.mode === 'transliterated' && source !== undefined) {
      const message = transliterate(source, tag, { keep: context.keep });
      put(key, message);
      entries[key] = { ...hashes, value: valueHash(message), kind: 'transliterated', derived: derivedHash(tag, source) };
    } else {
      const message = pseudoLocalize(english.message, tag as PseudoTag, { keep: context.keep });
      put(key, message);
      entries[key] = { ...hashes, value: valueHash(message), kind: 'pseudo' };
    }
  }
  return { written: language.needed.length - unchanged.length, unchanged };
}
