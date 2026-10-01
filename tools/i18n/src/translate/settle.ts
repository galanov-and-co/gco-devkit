/**
 * What a language gets without a model (design §4.4): a `translate: false` key's copy of the English, a `manual`
 * value recorded with the English hash the first time the tool sees the flag, and keys English no longer has
 * removed. A `manual` value is not reviewed, but the validators still apply: its problems are returned, not
 * written over, since the value is a person's.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { messageOf, sourceHash, valueHash } from '../lock/hash.js';
import type { LanguagePlan } from './plan.js';
import type { Outcome } from './run.js';

export interface SettleContext {
  readonly en: SourceCatalog;
  readonly lock: Lock;
  /** Validates a manual value, returning its problems. */
  readonly validate: (key: string, message: string) => string[];
}

/**
 * Applies `language`'s copies and manual records to `catalog` and the lock, after its model batches, so the briefs
 * show the translations only; returns the manual values' problems.
 */
export function settle(context: SettleContext, language: LanguagePlan, catalog: Record<string, TranslationCatalog[string]>): Outcome[] {
  const entries = (context.lock.entries[language.tag] ??= {});
  for (const key of language.copies) {
    const english = context.en[key] as SourceCatalog[string];
    catalog[key] = english.message;
    entries[key] = { source: sourceHash(english), value: valueHash(english.message), kind: 'copy' };
  }
  const problems: Outcome[] = [];
  for (const key of language.manual) {
    const english = context.en[key] as SourceCatalog[string];
    const message = messageOf(catalog[key] as TranslationCatalog[string]);
    entries[key] = { source: sourceHash(english), value: valueHash(message), kind: 'manual' };
    const found = context.validate(key, message);
    if (found.length > 0) problems.push({ key, reason: `the manual value ${found.join('; ')}` });
  }
  return problems;
}

/** Removes the keys English no longer has; first, so no brief shows them as current translations. */
export function dropOrphans(lock: Lock, language: LanguagePlan, catalog: Record<string, TranslationCatalog[string]>): void {
  const entries = lock.entries[language.tag] ?? {};
  for (const key of language.orphans) {
    delete catalog[key];
    delete entries[key];
  }
}

/** Whether `language` has anything for `settle` to do. */
export const unsettled = (language: LanguagePlan): boolean => language.copies.length + language.manual.length + language.orphans.length > 0;
