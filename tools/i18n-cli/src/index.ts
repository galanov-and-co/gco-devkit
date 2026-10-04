/**
 * The library behind `gco-i18n`: what the CLI runs, and what Phase 9's `translate` builds on.
 */
export { check } from './check/index.js';
export { overThreshold } from './check/qualify.js';
export { emptyLock, parseLock, readLock, serializeLock, writeLock, LOCK_VERSION } from './lock/format.js';
export type { Entry, EntryKind, LanguageRecord, LedgerRecord, Lock, ModelCell, Review } from './lock/format.js';
export { catalogHash, catalogPath, recordCatalog, sourceHash, textHash, valueHash } from './lock/hash.js';
export { importLock } from './lock/import.js';
export { updateLock } from './lock/shared.js';
export type { ImportResult } from './lock/import.js';
export { preflight } from './preflight/index.js';
export type { Command, Preflight, Ready } from './preflight/index.js';
export { isNewShape } from './preflight/spec.js';
export { formatReport } from './problem.js';
export type { Problem } from './problem.js';
export { readProduct, BRIEF_FILE, EN_FILE, LOCK_FILE, SETS_FILE, SPEC_FILE } from './product.js';
export type { Component, Product } from './product.js';
export { builtDirectories, generate, sync } from './sync/index.js';
export type { Output, SyncResult } from './sync/index.js';
