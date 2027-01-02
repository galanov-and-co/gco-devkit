/**
 * The preflight every command runs first: read-only, and it reports every problem it finds at once,
 * each with its file, key or language, the problem and the fix. A command acts only when it finds none.
 */

import { compileSource } from '@galanov-and-co/i18n/build';
import type { CompiledSource, SourceCatalog } from '@galanov-and-co/i18n/build';
import type { ResolvedSets } from '@galanov-and-co/i18n/registry';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Lock } from '../lock/format.js';
import type { Problem } from '../problem.js';
import { BRIEF_FILE, EN_FILE, LOCK_FILE } from '../product.js';
import type { Product } from '../product.js';
import { generate, scoped } from '../sync/index.js';
import { pickerProblems } from '../sync/picker.js';
import { CONFLICT_MARKER, lockedPaths, RESOLVE_ENGLISH, TAKE_ONE_SIDE, tracked, unmergedPaths, withRecovery } from './merge.js';
import { ownedFiles, ownedProblems, shapeless } from './owned.js';
import { productLanguages, resolveSpec } from './spec.js';
import { versionProblems } from './versions.js';

export type Command = 'sync' | 'check' | 'translate' | 'doctor';

/** What the commands go on to read once the preflight passes. */
export interface Ready {
  readonly sets: ResolvedSets;
  /** Every language some component ships, pseudo-locales included. */
  readonly languages: readonly string[];
  readonly en: SourceCatalog;
  readonly source: CompiledSource;
  readonly lock: Lock;
}

export interface Preflight {
  readonly problems: readonly Problem[];
  /** Present when there are no problems. */
  readonly ready?: Ready;
}

const catalogFile = (tag: string): string => `i18n/${tag}.json`;

/** The optional fields of an `en.json` entry, each with the type it must have. */
const OPTIONAL: Readonly<Record<string, readonly [string, (value: unknown) => boolean]>> = {
  maxLength: ['a positive whole number', (v) => typeof v === 'number' && Number.isInteger(v) && v > 0],
  placeholders: [
    'an object of placeholder names to descriptions',
    (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((d) => typeof d === 'string'),
  ],
  tone: ['a string', (v) => typeof v === 'string' && v.trim() !== ''],
  translate: ['true or false', (v) => typeof v === 'boolean'],
  identicalAllowed: ['true or false', (v) => typeof v === 'boolean'],
};
const FIELDS = ['message', 'context', ...Object.keys(OPTIONAL)];

/** An entry's unknown or mistyped fields, and `identicalAllowed` beside `translate: false`, which keeps the English anyway. */
function fieldProblems(entry: Readonly<Record<string, unknown>>): string[] {
  const problems = Object.entries(entry).flatMap(([field, value]) => {
    if (field === 'message' || field === 'context') return [];
    const rule = Object.hasOwn(OPTIONAL, field) ? OPTIONAL[field] : undefined;
    if (rule === undefined) return [`has an unknown field "${field}"; the fields are ${FIELDS.join(', ')}.`];
    return rule[1](value) ? [] : [`"${field}" must be ${rule[0]}.`];
  });
  if (entry['translate'] === false && Object.hasOwn(entry, 'identicalAllowed')) {
    problems.push('has "identicalAllowed" beside "translate": false, which keeps the English in every language; drop one.');
  }
  return problems;
}

/** A product file's text when git left conflict markers in it, else undefined. */
function conflicted(product: Product, file: string): string | undefined {
  const at = path.join(product.root, file);
  if (!existsSync(at)) return undefined;
  const text = readFileSync(at, 'utf8');
  return CONFLICT_MARKER.test(text) ? text : undefined;
}

/** Every file the lock records, read from its lines when conflict markers leave it unparsable. */
function recordedFiles(product: Product): string[] {
  if (typeof product.lock === 'object') return Object.keys(product.lock.files);
  const text = conflicted(product, LOCK_FILE);
  return text === undefined ? [] : lockedPaths(text);
}

function catalogProblems(product: Product): { problems: Problem[]; source?: CompiledSource } {
  const problems: Problem[] = [];
  let source: CompiledSource | undefined;
  const { en } = product;
  if (typeof en === 'string') {
    problems.push(
      conflicted(product, EN_FILE) === undefined
        ? { file: EN_FILE, problem: en, fix: 'write the English source catalog.' }
        : { file: EN_FILE, problem: 'has merge conflict markers.', fix: RESOLVE_ENGLISH },
    );
  } else {
    const fix = `correct it in ${EN_FILE}.`;
    let shaped = true;
    for (const [key, entry] of Object.entries(en)) {
      // Every plain object has these names, so a read by key finds one in a catalog that lacks it.
      if (key in Object.prototype) {
        problems.push({ file: EN_FILE, key, problem: 'is a name every JavaScript object already has.', fix: `rename the key in ${EN_FILE}.` });
        shaped = false;
      } else if (typeof entry !== 'object' || entry === null || typeof entry.message !== 'string') {
        problems.push({ file: EN_FILE, key, problem: 'has no "message" string.', fix });
        shaped = false;
      } else {
        if (typeof entry.context !== 'string' || entry.context.trim() === '') {
          problems.push({
            file: EN_FILE,
            key,
            problem: 'has no context.',
            fix: `write in "context" what the text is and where it appears (${EN_FILE}).`,
          });
        }
        for (const problem of fieldProblems(entry)) problems.push({ file: EN_FILE, key, problem, fix });
      }
    }
    if (shaped) {
      source = compileSource(en);
      for (const { key, problem } of source.problems) problems.push({ file: EN_FILE, key, problem: `${problem}.`, fix });
      problems.push(...pickerProblems(en, source));
    }
  }
  if (product.brief === undefined || product.brief.trim() === '') {
    problems.push({
      file: BRIEF_FILE,
      problem: product.brief === undefined ? 'missing.' : 'empty.',
      fix: 'write the product brief.',
    });
  }
  // A file git left conflict markers in is a merge's: a plain restore fails on the unmerged path.
  const merge = { problem: 'has merge conflict markers.', fix: TAKE_ONE_SIDE };
  for (const [tag, catalog] of product.catalogs) {
    if (typeof catalog === 'string') {
      const file = catalogFile(tag);
      problems.push({
        file,
        language: tag,
        ...(conflicted(product, file) === undefined
          ? { problem: catalog, fix: `correct the JSON, or restore the file (git checkout -- ${file}).` }
          : merge),
      });
    } else {
      const file = catalogFile(tag);
      for (const key of shapeless(catalog)) {
        problems.push({
          file,
          language: tag,
          key,
          problem: 'is not a message: write a string, or an object with a "message" string.',
          fix: `correct it, or restore the file (git checkout -- ${file}).`,
        });
      }
    }
  }
  if (typeof product.lock === 'string') {
    problems.push({
      file: LOCK_FILE,
      ...(conflicted(product, LOCK_FILE) === undefined
        ? { problem: product.lock.replace(`${LOCK_FILE}: `, ''), fix: `restore it (git checkout -- ${LOCK_FILE}).` }
        : merge),
    });
  }
  return source === undefined ? { problems } : { problems, source };
}

/**
 * The rows, in the order they are reported: versions, spec, owned files, catalogs, language files. `components` (`sync
 * --component`) narrows the Versions row to the named components: an image's build context holds its own component
 * alone. The other rows judge the whole product.
 */
export function preflight(product: Product, command: Command, options: { readonly components?: readonly string[] } = {}): Preflight {
  const spec = resolveSpec(product, 'development');
  const problems: Problem[] = [...versionProblems(scoped(product, options.components), spec.sets), ...spec.problems];
  const catalogs = catalogProblems(product);
  const languages = spec.sets === undefined ? [] : productLanguages(spec.sets);
  if (typeof product.lock === 'object') {
    const { sets } = spec;
    const { source } = catalogs;
    const regenerate = (): ReadonlyMap<string, string> | undefined =>
      sets === undefined || source === undefined
        ? undefined
        : new Map(
            generate(product, { sets, languages, en: product.en as SourceCatalog, source }, { built: false })
              .filter((output) => output.kind === 'committed')
              .map((output) => [output.file, output.content]),
          );
    problems.push(...ownedProblems(product, product.lock, { languages, regenerate }));
  }
  problems.push(...catalogs.problems);
  // sync writes the missing files.
  if (command !== 'sync') {
    for (const tag of languages) {
      if (tag !== 'en' && !product.catalogs.has(tag)) {
        problems.push({ file: catalogFile(tag), language: tag, problem: 'missing.', fix: 'run gco-i18n sync.' });
      }
    }
  }
  // Printed once, last, however many refusals point at it: each would otherwise repeat every recorded path.
  if (problems.length > 0) {
    const files = tracked(product.root, ownedFiles(product, recordedFiles(product), languages));
    return { problems: withRecovery(problems, files, unmergedPaths(product.root, files)) };
  }
  if (spec.sets === undefined || catalogs.source === undefined) return { problems };
  return {
    problems,
    ready: {
      sets: spec.sets,
      languages,
      en: product.en as SourceCatalog,
      source: catalogs.source,
      lock: product.lock as Lock,
    },
  };
}
