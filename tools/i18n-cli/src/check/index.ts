/**
 * `gco-i18n check`: deterministic, never calls a model. After the preflight, the classes: missing,
 * stale (a transliterated value its source language's value has moved on from included), orphan, empty, context-less
 * (the preflight's Catalogs row), invalid, unreviewed, stale sync output and a shipped language over the qualification
 * threshold; then the repository budget, and scope shrink against `--base`.
 * `--class` runs one class (lefthook's `commit-msg` runs scope shrink alone).
 */
import { compileTranslation } from '@galanov-and-co/i18n/build';
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { SYNC, TRANSLATE_WITHOUT_MODEL, translateWithGoAhead } from '../command.js';
import type { Entry } from '../lock/format.js';
import { isManual, messageOf, sourceHash } from '../lock/hash.js';
import { omit } from '../omit.js';
import { preflight } from '../preflight/index.js';
import type { Ready } from '../preflight/index.js';
import type { Problem } from '../problem.js';
import type { Product } from '../product.js';
import { EN_FILE, SPEC_FILE } from '../product.js';
import { generate } from '../sync/index.js';
import { isPseudo } from '../sync/output.js';
import { copyDue, isCopied } from '../translate/copies.js';
import { derivedHash, languagePlan, modeOf } from '../translate/plan.js';
import { repositoryBudget } from './budget.js';
import { closed, overThreshold, remedy } from './qualify.js';
import { scopeShrink } from './scope.js';
import { codePoints, hasLetters, identicalAllowed, scriptProblem, textOf } from './validate.js';

const RETRANSLATE = `run ${translateWithGoAhead()}.`;
const TRANSFORM = `run ${TRANSLATE_WITHOUT_MODEL}.`;
const COPY = `run ${SYNC}.`;

/** The classes `check --class` names. `preflight` is the preflight's rows, which every catalog class needs first. */
export const CHECK_CLASSES = [
  'preflight',
  'missing',
  'stale',
  'orphan',
  'empty',
  'invalid',
  'unreviewed',
  'stale-sync',
  'qualification',
  'budget',
  'scope-shrink',
] as const;
export type CheckClass = (typeof CHECK_CLASSES)[number];

export interface CheckOptions {
  /** The ref scope shrink compares with; without it, scope shrink does not run. */
  readonly base?: string | undefined;
  /** A commit message file whose `i18n-scope` trailer counts (lefthook's `commit-msg`). */
  readonly messageFile?: string | undefined;
  /** Run this class only. */
  readonly only?: CheckClass | undefined;
}

type Classed = Problem & { readonly class: CheckClass };
const strip = (classed: Classed): Problem => omit(classed, 'class');

/** The language `tag` is transliterated from, when the product ships one the preflight let through. */
interface Source {
  readonly from: string;
  readonly catalog: TranslationCatalog;
  /** The keys a model writes in it before they can be transliterated. */
  readonly needed: ReadonlySet<string>;
}

/** What one language's catalog is checked against; `derivedFrom` is the source of a transliterated language. */
interface Against {
  readonly ready: Ready;
  readonly keep: readonly string[];
  readonly derivedFrom?: Source | undefined;
}

/** The problems of one language's catalog. */
function languageProblems(tag: string, catalog: TranslationCatalog, { ready, keep, derivedFrom }: Against): Classed[] {
  const file = `i18n/${tag}.json`;
  const problems: Classed[] = [];
  /** Records `problem` at `key` with its fix, in class `cls` (default: invalid). */
  const add = (key: string, problem: string, { fix, cls = 'invalid' }: { fix: string; cls?: CheckClass }): void =>
    void problems.push({ file, key, language: tag, problem, fix, class: cls });
  const pseudo = isPseudo(tag);
  const entries = ready.lock.entries[tag] ?? {};
  /** Whether sync would write `key`'s copy of the English again. */
  const uncopied = (key: string): boolean => {
    const english = ready.en[key];
    return english !== undefined && isCopied(english) && copyDue(english, { value: catalog[key], entry: entries[key], hash: sourceHashOf(english) });
  };
  /** What writes `key`'s value again: sync a copy, a transform without a model, a model under a go-ahead. */
  const again = (key: string): string => {
    if (uncopied(key)) return COPY;
    return pseudo || (derivedFrom !== undefined && !derivedFrom.needed.has(key)) ? TRANSFORM : RETRANSLATE;
  };
  /** The fix for an invalid value. */
  const fixOf = (key: string): string => {
    if (uncopied(key)) return COPY;
    // Written from English, so none of its values is corrected by hand; a run keeps one whose entry is current.
    if (pseudo) return `delete it from ${file}, then ${TRANSFORM}`;
    return `correct it, marking it "manual": true, or ${RETRANSLATE}`;
  };
  const compiled = compileTranslation(catalog, { locale: tag, source: ready.source });
  for (const { key, problem } of compiled.problems) {
    if (problem === 'has no translation') add(key, 'missing.', { fix: again(key), cls: 'missing' });
    else if (problem === 'is not in English') add(key, 'is not in i18n/en.json.', { fix: `delete it from ${file}.`, cls: 'orphan' });
    else add(key, `invalid: ${problem}.`, { fix: fixOf(key) });
  }
  for (const key of Object.keys(catalog)) {
    const english = ready.en[key];
    if (english === undefined) continue;
    const value = catalog[key]!;
    const message = messageOf(value);
    const manual = isManual(value);
    const entry = entries[key];
    if (message.trim() === '') {
      // No run writes over a person's value for the current English (plan.ts); sync copies a translate: false key whatever it holds.
      const theirs = manual && !isCopied(english) && (entry === undefined || entry.source === sourceHashOf(english));
      add(key, 'empty.', { fix: theirs ? 'write its message.' : again(key), cls: 'empty' });
      continue;
    }
    if (entry !== undefined) {
      if (entry.source !== sourceHashOf(english)) add(key, 'stale: the English, its context or its limits changed.', { fix: again(key), cls: 'stale' });
      else if (!manual && entry.kind === 'model' && entry.review === undefined) {
        add(key, 'unreviewed: a model translation with no review record.', { fix: RETRANSLATE, cls: 'unreviewed' });
      } else if (entry.kind === 'transliterated' && derivedFrom !== undefined) {
        // What translate would write again (plan.ts `stale`): the source language's value is not the one derived from.
        const source = derivedFrom.catalog[key];
        const text = source === undefined ? '' : messageOf(source);
        if (text.trim() !== '' && entry['derived'] !== derivedHash(tag, text)) {
          add(key, `stale: its value in i18n/${derivedFrom.from}.json or the transliteration table changed since it was derived.`, { fix: again(key), cls: 'stale' });
        }
      }
    } else if (!manual) add(key, 'stale: not recorded in translate.lock.', { fix: again(key), cls: 'stale' });
    const kind = manual ? 'manual' : entry?.kind;
    const text = typeof compiled.catalog[key] === 'undefined' ? undefined : textOf(compiled.catalog[key]);
    if (isCopied(english)) {
      if (message !== english.message) add(key, 'invalid: translate is false, so it must equal the English.', { fix: COPY });
      continue;
    }
    if (text === undefined || pseudo) continue;
    const limit = english['maxLength'];
    if (typeof limit === 'number' && codePoints(text) > limit) {
      add(key, `invalid: ${codePoints(text)} code points, over maxLength ${limit}.`, { fix: fixOf(key) });
    }
    const script = scriptProblem(text, tag, keep);
    if (script !== undefined) add(key, `invalid: ${script}.`, { fix: fixOf(key) });
    if (message === english.message && kind !== 'manual' && !(identicalAllowed(english) && reviewedForIdentical(entry, derivedFrom)) && hasLetters(text)) {
      add(key, 'invalid: identical to the English.', { fix: identicalFix({ tag, key, english, derivedFrom }) });
    }
    for (const term of keep) {
      if (english.message.includes(term) && !message.includes(term)) add(key, `invalid: drops the keep term "${term}".`, { fix: fixOf(key) });
    }
  }
  return problems;
}

/**
 * Whether `entry` lets a value equal the English under `identicalAllowed`: a model value whose review did not end
 * disputed, or a value transliterated from the language it derives from (transform.ts: such an entry counts as reviewed).
 */
function reviewedForIdentical(entry: Entry | undefined, derivedFrom: Source | undefined): boolean {
  if (entry?.kind === 'model') return entry.review !== undefined && entry.review.result !== 'disputed';
  return entry?.kind === 'transliterated' && derivedFrom !== undefined;
}

/**
 * The fix for a value identical to the English. A plain run plans nothing for a reviewed model value, so the run named is
 * one of `--keys`; a transliterated value follows its source language's value, which `--keys` does not reach and a run
 * without a model derives again.
 */
function identicalFix({ tag, key, english, derivedFrom }: { tag: string; key: string; english: SourceCatalog[string]; derivedFrom: Source | undefined }): string {
  const field = identicalAllowed(english) ? '' : `set "identicalAllowed": true on the key in ${EN_FILE} where ${tag} writes it as the English, `;
  if (derivedFrom !== undefined) {
    return `${field}correct its value in i18n/${derivedFrom.from}.json, marking it "manual": true, and run ${TRANSLATE_WITHOUT_MODEL}; or correct it here, marking it "manual": true.`;
  }
  return `${field}correct it, marking it "manual": true, or run ${translateWithGoAhead(`--only ${tag} --keys ${key} --note "<what was wrong>"`)}.`;
}

const SOURCE = new WeakMap<object, string>();
function sourceHashOf(entry: SourceCatalog[string]): string {
  let hash = SOURCE.get(entry);
  if (hash === undefined) SOURCE.set(entry, (hash = sourceHash(entry)));
  return hash;
}

/** Committed sync surfaces that differ from what sync would write now. */
function staleSync(product: Product, ready: Ready): Classed[] {
  return generate(product, ready, { built: false })
    .filter((o) => o.kind === 'committed')
    .filter((o) => {
      const file = path.join(product.root, o.file);
      return !existsSync(file) || readFileSync(file, 'utf8') !== o.content;
    })
    .map((o) => ({ file: o.file, problem: 'out of date: sync would write it differently.', fix: 'run gco-i18n sync.', class: 'stale-sync' as const }));
}

/** The catalog classes: everything after the preflight that reads the catalogs and the lock. */
function catalogProblems(product: Product, ready: Ready): Classed[] {
  const spec = product.spec as Record<string, unknown>;
  const keep = ((spec['i18n'] as Record<string, unknown>)['keep'] as string[] | undefined) ?? [];
  const found: Classed[] = [];
  for (const tag of ready.languages) {
    const catalog = product.catalogs.get(tag);
    const { from } = modeOf(tag, ready.languages);
    const source = from === undefined ? undefined : product.catalogs.get(from);
    const derivedFrom = from === undefined || typeof source !== 'object' ? undefined : { from, catalog: source, needed: new Set(languagePlan(from, { catalogs: product.catalogs, ready }).needed.map((unit) => unit.key)) };
    if (tag !== 'en' && typeof catalog === 'object') found.push(...languageProblems(tag, catalog, { ready, keep, derivedFrom }));
    const record = ready.lock.languages[tag];
    const over = record === undefined ? undefined : overThreshold(record);
    if (record !== undefined && over !== undefined) {
      found.push({
        file: `i18n/${tag}.json`,
        language: tag,
        problem: `over the qualification threshold: ${closed(over)}`,
        fix: remedy(tag, record),
        class: 'qualification',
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
        class: 'orphan',
      });
    }
  }
  found.push(...staleSync(product, ready));
  return found;
}

/**
 * Every class, or `options.only`. Scope shrink runs only with `options.base`. The budget and scope shrink read git and
 * the spec, not the catalogs, so they run whatever the preflight finds ({@link checkGitClass} runs either alone without
 * reading the product).
 */
export function check(product: Product, options: CheckOptions = {}): Problem[] {
  const runs = (cls: CheckClass): boolean => options.only === undefined || options.only === cls;
  const found: Problem[] = [];
  if (options.only === undefined || !['budget', 'scope-shrink'].includes(options.only)) {
    const { problems, ready } = preflight(product, 'check');
    if (ready === undefined) found.push(...problems);
    else if (options.only !== 'preflight') found.push(...catalogProblems(product, ready).filter((p) => runs(p.class)).map(strip));
  }
  if (runs('budget')) found.push(...repositoryBudget(product.root, product.spec));
  if (runs('scope-shrink') && options.base !== undefined) {
    found.push(...scopeShrink(product.root, { base: options.base, messageFile: options.messageFile }));
  }
  // The preflight's merge recovery stays the report's last entry.
  return [...found.filter((p) => p.kind === undefined), ...found.filter((p) => p.kind !== undefined)];
}

/**
 * `check --class budget` or `--class scope-shrink` for the product at `root`, reading only the spec and git: the
 * `commit-msg` hook's path, which must stay within 3 s at 216 languages, so it never parses a catalog or the lock.
 */
export function checkGitClass(root: string, only: 'budget' | 'scope-shrink', options: CheckOptions = {}): Problem[] {
  if (only === 'scope-shrink') {
    if (options.base === undefined) throw new Error('check --class scope-shrink needs --base <ref>.');
    return scopeShrink(root, { base: options.base, messageFile: options.messageFile });
  }
  let spec: Record<string, unknown> | string;
  try {
    spec = JSON.parse(readFileSync(path.join(root, SPEC_FILE), 'utf8')) as Record<string, unknown>;
  } catch (error) {
    spec = (error as Error).message;
  }
  return repositoryBudget(root, spec);
}
