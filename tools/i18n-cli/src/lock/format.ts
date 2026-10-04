/**
 * `i18n/translate.lock` (decisions.md PD-12): JSON with every key sorted and one record per line, so two branches
 * that translate different keys or languages merge without conflict.
 *
 * Records are open: a field this version does not name is kept, sorted, on read and write. Phase 9 extends the
 * format that way, never by changing a field named here: the `single-provider` marker on a review, and the
 * experimental quality checks' totals (translate/quality/) beside a language's signals and in the ledger.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

import { replaceFile } from '../atomic.js';

export const LOCK_VERSION = 1;

/** Who produced a translation, a review or a signal: the model row (category), its provider and model. */
export interface ModelCell {
  readonly row: string;
  readonly provider: string;
  readonly model: string;
}

export type EntryKind = 'model' | 'manual' | 'copy' | 'transliterated' | 'pseudo';

export interface Review extends ModelCell {
  readonly result: 'pass' | 'corrected' | 'disputed';
  /** Why the reviewer disputed it. */
  readonly reason?: string;
  /** Reviewed on the translator's provider: only one was logged in (decisions.md PD-18). */
  readonly 'single-provider'?: true;
}

/** One (unit, language). */
export interface Entry {
  /** `sourceHash` of the English entry the value was written for. */
  readonly source: string;
  /** `valueHash` of the written message. */
  readonly value: string;
  readonly kind: EntryKind;
  readonly translator?: ModelCell;
  readonly review?: Review;
  readonly [field: string]: unknown;
}

/** One language's qualification signals and latest verdict (decisions.md PD-15), each with the cell behind it. */
export interface LanguageRecord {
  /** Keys assessed. */
  readonly keys: number;
  /** Distinct keys failing language-ID or disputed after two rounds. */
  readonly failing: number;
  readonly lid?: ModelCell & { readonly failed: number };
  readonly disputed?: ModelCell & { readonly count: number };
  readonly verdict?: ModelCell & { readonly value: 'native' | 'usable' | 'cannot'; readonly reason?: string };
  readonly [field: string]: unknown;
}

/** Spend under one owner go-ahead id (plan.md Execution Setup rule 4). */
export interface LedgerRecord {
  readonly calls: number;
  readonly outputTokens: number;
  readonly [field: string]: unknown;
}

export interface Lock {
  /** Per language, per unit (message key). */
  entries: Record<string, Record<string, Entry>>;
  /** Product-relative path to `fileHash` of every owned file as the tool last wrote it. */
  files: Record<string, string>;
  languages: Record<string, LanguageRecord>;
  ledger: Record<string, LedgerRecord>;
}

export const emptyLock = (): Lock => ({ entries: {}, files: {}, languages: {}, ledger: {} });

/** A 96-bit digest, base64url: short enough for a lock of 216 languages × 1,000 keys. */
export const digest = (text: string): string => createHash('sha256').update(text).digest('base64url').slice(0, 16);

/** JSON with object keys sorted at every depth. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

const sortedKeys = (record: object): string[] => Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** One section: a record per line, or (entries) a language per block and a unit per line. */
function section(record: Record<string, unknown>, depth: number, indent: string): string {
  const keys = sortedKeys(record);
  if (keys.length === 0) return '{}';
  const lines = keys.map((key) => {
    const value = record[key];
    const body = depth > 1 ? section(value as Record<string, unknown>, depth - 1, `${indent}  `) : canonical(value);
    return `${indent}  ${JSON.stringify(key)}: ${body}`;
  });
  return `{\n${lines.join(',\n')}\n${indent}}`;
}

export function serializeLock(lock: Lock): string {
  const sections: [string, string][] = [
    ['entries', section(lock.entries, 2, '  ')],
    ['files', section(lock.files, 1, '  ')],
    ['languages', section(lock.languages, 1, '  ')],
    ['ledger', section(lock.ledger, 1, '  ')],
    ['version', String(LOCK_VERSION)],
  ];
  return `{\n${sections.map(([name, body]) => `  "${name}": ${body}`).join(',\n')}\n}\n`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** @throws Error naming what is malformed. */
export function parseLock(text: string, file: string): Lock {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not JSON (${(error as Error).message})`);
  }
  if (!isRecord(raw) || raw['version'] !== LOCK_VERSION) {
    throw new Error(`${file}: not a translate.lock of version ${LOCK_VERSION}`);
  }
  const lock = emptyLock();
  for (const name of ['entries', 'files', 'languages', 'ledger'] as const) {
    const value = raw[name] ?? {};
    if (!isRecord(value)) throw new Error(`${file}: "${name}" must be an object`);
    Object.assign(lock[name], value);
  }
  return lock;
}

export function readLock(file: string): Lock {
  return existsSync(file) ? parseLock(readFileSync(file, 'utf8'), file) : emptyLock();
}

/**
 * Writes `lock` only when its bytes differ from the file's, so a run that changed nothing writes nothing; by rename, so
 * a concurrent reader never sees a part. It takes no hold: a writer that read the lock first uses `updateLock`
 * (shared.ts).
 */
export const writeLock = (file: string, lock: Lock): boolean => replaceFile(file, serializeLock(lock));
