/**
 * The languages written without a model (design §4.4): the pseudo-locales by their fixed transform (`./build`'s
 * `pseudoLocalize`), recorded with kind `pseudo`, which counts as reviewed.
 */
import { pseudoLocalize } from '@galanov-and-co/i18n/build';
import type { PseudoTag, SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { sourceHash, valueHash } from '../lock/hash.js';
import type { LanguagePlan } from './plan.js';

export interface TransformContext {
  readonly en: SourceCatalog;
  readonly lock: Lock;
  readonly keep: readonly string[];
}

/** Writes `language`'s needed units into `catalog` and the lock by its transform; returns how many. */
export function transform(context: TransformContext, language: LanguagePlan, catalog: Record<string, TranslationCatalog[string]>): number {
  const entries = (context.lock.entries[language.tag] ??= {});
  for (const { key, english } of language.needed) {
    const message = pseudoLocalize(english.message, language.tag as PseudoTag, { keep: context.keep });
    catalog[key] = message;
    entries[key] = { source: sourceHash(english), value: valueHash(message), kind: 'pseudo' };
  }
  return language.needed.length;
}
