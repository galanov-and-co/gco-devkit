/**
 * `gco-i18n check`: deterministic, never calls a model (design §4.4). After the preflight, the classes: missing,
 * stale, orphan, empty, context-less (the preflight's Catalogs row), invalid, unreviewed, stale sync output and a
 * shipped language over the qualification threshold. Scope shrink and the repository budget are Phase 10's.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { compileTranslation } from '@galanov-and-co/i18n/build';
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { isManual, messageOf, sourceHash } from '../lock/hash.js';
import { preflight } from '../preflight/index.js';
import type { Ready } from '../preflight/index.js';
import type { Problem } from '../problem.js';
import type { Product } from '../product.js';
import { generate } from '../sync/index.js';
import { isPseudo } from '../sync/output.js';
import { overThreshold } from './qualify.js';
import { codePoints, hasLetters, scriptProblem, textOf } from './validate.js';

const RETRANSLATE = 'run gco-i18n translate.';

/** The problems of one language's catalog. */
function languageProblems(tag: string, catalog: TranslationCatalog, ready: Ready, keep: readonly string[]): Problem[] {
  const file = `i18n/${tag}.json`;
  const problems: Problem[] = [];
  const add = (key: string, problem: string, fix: string): void => void problems.push({ file, key, language: tag, problem, fix });
  const pseudo = isPseudo(tag);
  const compiled = compileTranslation(catalog, { locale: tag, source: ready.source });
  for (const { key, problem } of compiled.problems) {
    if (problem === 'has no translation') add(key, 'missing.', RETRANSLATE);
    else if (problem === 'is not in English') add(key, 'is not in i18n/en.json.', `delete it from ${file}.`);
    else add(key, `invalid: ${problem}.`, `correct it, marking it "manual": true, or ${RETRANSLATE}`);
  }
  const entries = ready.lock.entries[tag] ?? {};
  for (const key of Object.keys(catalog)) {
    const english = ready.en[key];
    if (english === undefined) continue;
    const value = catalog[key] as TranslationCatalog[string];
    const message = messageOf(value);
    if (message.trim() === '') {
      add(key, 'empty.', RETRANSLATE);
      continue;
    }
    const manual = isManual(value);
    const entry = entries[key];
    if (entry !== undefined) {
      if (entry.source !== sourceHashOf(english)) add(key, 'stale: the English, its context or its limits changed.', RETRANSLATE);
      else if (!manual && entry.kind === 'model' && entry.review === undefined) {
        add(key, 'unreviewed: a model translation with no review record.', RETRANSLATE);
      }
    } else if (!manual) add(key, 'stale: not recorded in translate.lock.', RETRANSLATE);
    const kind = manual ? 'manual' : entry?.kind;
    const fix = `correct it, marking it "manual": true, or ${RETRANSLATE}`;
    const text = typeof compiled.catalog[key] === 'undefined' ? undefined : textOf(compiled.catalog[key]);
    if (english['translate'] === false) {
      if (message !== english.message) add(key, 'invalid: translate is false, so it must equal the English.', 'copy the English message.');
      continue;
    }
    if (text === undefined || pseudo) continue;
    const limit = english['maxLength'];
    if (typeof limit === 'number' && codePoints(text) > limit) {
      add(key, `invalid: ${codePoints(text)} characters, over maxLength ${limit}.`, fix);
    }
    const script = scriptProblem(text, tag, keep);
    if (script !== undefined) add(key, `invalid: ${script}.`, fix);
    if (message === english.message && kind !== 'manual' && hasLetters(text)) {
      add(key, 'invalid: identical to the English.', fix);
    }
    for (const term of keep) {
      if (english.message.includes(term) && !message.includes(term)) add(key, `invalid: drops the keep term "${term}".`, fix);
    }
  }
  return problems;
}

const SOURCE = new WeakMap<object, string>();
function sourceHashOf(entry: SourceCatalog[string]): string {
  let hash = SOURCE.get(entry);
  if (hash === undefined) SOURCE.set(entry, (hash = sourceHash(entry)));
  return hash;
}

/** Committed sync surfaces that differ from what sync would write now. */
function staleSync(product: Product, ready: Ready): Problem[] {
  return generate(product, ready, { built: false })
    .filter((o) => o.kind === 'committed')
    .filter((o) => {
      const file = path.join(product.root, o.file);
      return !existsSync(file) || readFileSync(file, 'utf8') !== o.content;
    })
    .map((o) => ({ file: o.file, problem: 'out of date: sync would write it differently.', fix: 'run gco-i18n sync.' }));
}

export function check(product: Product): Problem[] {
  const { problems, ready } = preflight(product, 'check');
  if (ready === undefined) return [...problems];
  const spec = product.spec as Record<string, unknown>;
  const keep = ((spec['i18n'] as Record<string, unknown>)['keep'] as string[] | undefined) ?? [];
  const found: Problem[] = [];
  for (const tag of ready.languages) {
    const catalog = product.catalogs.get(tag);
    if (tag !== 'en' && typeof catalog === 'object') found.push(...languageProblems(tag, catalog, ready, keep));
    const record = ready.lock.languages[tag];
    const over = record === undefined ? undefined : overThreshold(record);
    if (over !== undefined) {
      found.push({
        file: `i18n/${tag}.json`,
        language: tag,
        problem: `over the qualification threshold: ${over}.`,
        fix: `retranslate on max-intelligence, or omit ${tag} in .gco.spec.json.`,
      });
    }
  }
  const shipped = new Set(ready.languages);
  for (const tag of product.catalogs.keys()) {
    if (!shipped.has(tag)) {
      found.push({
        file: `i18n/${tag}.json`,
        language: tag,
        problem: 'orphan: no component ships this language.',
        fix: `delete i18n/${tag}.json, or add ${tag} to the product set in .gco.spec.json.`,
      });
    }
  }
  found.push(...staleSync(product, ready));
  return found;
}
