/**
 * A product as the tool reads it: `.gco.spec.json`, `i18n/` and the lock. Reading never throws; what cannot be read
 * is left undefined and reported by the preflight.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { parseLock } from './lock/format.js';
import type { Lock } from './lock/format.js';

export const SPEC_FILE = '.gco.spec.json';
export const EN_FILE = 'i18n/en.json';
export const BRIEF_FILE = 'i18n/brief.md';
export const LOCK_FILE = 'i18n/translate.lock';
/** The resolved sets per component (decisions.md PD-11), which `check --base` compares (Phase 10). */
export const SETS_FILE = 'i18n/resolved-sets.json';

export interface Component {
  readonly name: string;
  readonly type: string;
  /** Product-relative directory. */
  readonly path: string;
}

export interface Product {
  readonly root: string;
  /** The parsed spec, or the reason it could not be read. */
  readonly spec: Record<string, unknown> | string;
  readonly components: readonly Component[];
  /** `i18n/en.json`, or the reason it could not be read. */
  readonly en: SourceCatalog | string;
  readonly brief: string | undefined;
  /** Every `i18n/<tag>.json` but English: the catalog, or the reason it could not be read. */
  readonly catalogs: ReadonlyMap<string, TranslationCatalog | string>;
  /** The lock, or the reason it could not be read. */
  readonly lock: Lock | string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readJson(file: string): unknown {
  const text = readFileSync(file, 'utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`not valid JSON: ${(error as Error).message}`);
  }
}

function attempt<T>(read: () => T): T | string {
  try {
    return read();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing.' : (error as Error).message;
  }
}

export function readProduct(root: string): Product {
  const at = (file: string): string => path.join(root, file);
  const spec = attempt(() => {
    const raw = readJson(at(SPEC_FILE));
    if (!isRecord(raw)) throw new Error('must be a JSON object');
    return raw;
  });
  const listed = typeof spec === 'string' || !Array.isArray(spec['components']) ? [] : (spec['components'] as unknown[]);
  const components = listed.filter(isRecord).map((c) => ({
    name: String(c['name']),
    type: String(c['type']),
    path: typeof c['path'] === 'string' ? c['path'] : String(c['name']),
  }));
  const en = attempt(() => {
    const raw = readJson(at(EN_FILE));
    if (!isRecord(raw)) throw new Error('must be a JSON object of messages');
    return raw as SourceCatalog;
  });
  const brief = existsSync(at(BRIEF_FILE)) ? readFileSync(at(BRIEF_FILE), 'utf8') : undefined;
  const catalogs = new Map<string, TranslationCatalog | string>();
  const dir = at('i18n');
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (!name.endsWith('.json') || name === 'en.json' || `i18n/${name}` === SETS_FILE) continue;
    catalogs.set(
      name.slice(0, -'.json'.length),
      attempt(() => {
        const raw = readJson(path.join(dir, name));
        if (!isRecord(raw)) throw new Error('must be a JSON object of messages');
        return raw as TranslationCatalog;
      }),
    );
  }
  const lock = attempt(() =>
    existsSync(at(LOCK_FILE)) ? parseLock(readFileSync(at(LOCK_FILE), 'utf8'), LOCK_FILE) : parseLock('{"version":1}', LOCK_FILE),
  );
  return { root, spec, components, en, brief, catalogs, lock };
}
