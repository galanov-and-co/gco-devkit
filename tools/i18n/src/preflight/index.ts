/**
 * The preflight every command runs first (design §4.4): read-only, and it reports every problem it finds at once,
 * each with its file, key or language, the problem and the fix. A command acts only when it finds none.
 */
import { compileSource } from '@galanov-and-co/i18n/build';
import type { CompiledSource, SourceCatalog } from '@galanov-and-co/i18n/build';
import type { ResolvedSets } from '@galanov-and-co/i18n/registry';

import type { Lock } from '../lock/format.js';
import type { Problem } from '../problem.js';
import { BRIEF_FILE, EN_FILE, LOCK_FILE } from '../product.js';
import type { Product } from '../product.js';
import { ownedProblems } from './owned.js';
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

/** The optional fields of an `en.json` entry (design §4.3), each with the type it must have. */
const OPTIONAL: Readonly<Record<string, readonly [string, (value: unknown) => boolean]>> = {
  maxLength: ['a positive whole number', (v) => typeof v === 'number' && Number.isInteger(v) && v > 0],
  placeholders: [
    'an object of placeholder names to descriptions',
    (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((d) => typeof d === 'string'),
  ],
  tone: ['a string', (v) => typeof v === 'string' && v.trim() !== ''],
  translate: ['true or false', (v) => typeof v === 'boolean'],
};
const FIELDS = ['message', 'context', ...Object.keys(OPTIONAL)];

/** An entry's unknown or mistyped fields. */
function fieldProblems(entry: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(entry).flatMap(([field, value]) => {
    if (field === 'message' || field === 'context') return [];
    const rule = OPTIONAL[field];
    if (rule === undefined) return [`has an unknown field "${field}"; the fields are ${FIELDS.join(', ')}.`];
    return rule[1](value) ? [] : [`"${field}" must be ${rule[0]}.`];
  });
}

function catalogProblems(product: Product): { problems: Problem[]; source?: CompiledSource } {
  const problems: Problem[] = [];
  let source: CompiledSource | undefined;
  const { en } = product;
  if (typeof en === 'string') {
    problems.push({ file: EN_FILE, problem: en, fix: 'write the English source catalog.' });
  } else {
    const fix = `correct it in ${EN_FILE}.`;
    let shaped = true;
    for (const [key, entry] of Object.entries(en)) {
      if (typeof entry !== 'object' || entry === null || typeof entry.message !== 'string') {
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
    }
  }
  if (product.brief === undefined || product.brief.trim() === '') {
    problems.push({
      file: BRIEF_FILE,
      problem: product.brief === undefined ? 'missing.' : 'empty.',
      fix: 'write the product brief.',
    });
  }
  for (const [tag, catalog] of product.catalogs) {
    if (typeof catalog === 'string') {
      problems.push({
        file: catalogFile(tag),
        language: tag,
        problem: catalog,
        fix: `correct the JSON, or restore the file (git checkout -- ${catalogFile(tag)}).`,
      });
    }
  }
  if (typeof product.lock === 'string') {
    problems.push({ file: LOCK_FILE, problem: product.lock.replace(`${LOCK_FILE}: `, ''), fix: `restore it (git checkout -- ${LOCK_FILE}).` });
  }
  return source === undefined ? { problems } : { problems, source };
}

/** The rows in the design's order: versions, spec, owned files, catalogs, language files. */
export function preflight(product: Product, command: Command): Preflight {
  const problems: Problem[] = [...versionProblems(product)];
  const spec = resolveSpec(product, 'development');
  problems.push(...spec.problems);
  const catalogs = catalogProblems(product);
  if (typeof product.lock === 'object') problems.push(...ownedProblems(product, product.lock));
  problems.push(...catalogs.problems);
  const languages = spec.sets === undefined ? [] : productLanguages(spec.sets);
  // sync writes the missing files (decisions.md PD-14).
  if (command !== 'sync') {
    for (const tag of languages) {
      if (tag !== 'en' && !product.catalogs.has(tag)) {
        problems.push({ file: catalogFile(tag), language: tag, problem: 'missing.', fix: 'run gco-i18n sync.' });
      }
    }
  }
  if (problems.length > 0 || spec.sets === undefined || catalogs.source === undefined) return { problems };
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
