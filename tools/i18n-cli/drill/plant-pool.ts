/**
 * The plant pool and plant insertion the drill reads (decisions.md PD-131): moved from the tool's plants check, which
 * step 13 removes, with only the imports and the pool's default path changed, so the drill's runs stay reproducible.
 */
import { readFileSync } from 'node:fs';

import { getLanguage } from '@galanov-and-co/i18n/registry';

import type { Lock, ModelCell } from '../src/lock/format.js';
import { batches, featureOf } from '../src/translate/batch.js';
import type { Batch, BatchOptions } from '../src/translate/batch.js';
import type { Unit } from '../src/translate/plan.js';

/** A quality check's totals for one translator cell, accumulated across runs and never deleted. */
export type CellTotals = ModelCell & Readonly<Record<string, number | string>>;

export const KINDS = ['negation', 'number', 'entity', 'dropped-clause'] as const;

/** One pool item: the original English, its changed form, the change kind and a context for the translator. */
export interface PoolItem {
  readonly id: string;
  readonly kind: (typeof KINDS)[number];
  readonly context: string;
  readonly original: string;
  readonly changed: string;
}

/** The drill's pool, `drill/plants.json`, beside this file. */
export const DEFAULT_POOL = new URL('./plants.json', import.meta.url);

/** @throws Error naming the file when it is not a list of pool items. */
export function loadPool(file: string | URL = DEFAULT_POOL): PoolItem[] {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  const valid = (item: unknown): item is PoolItem => {
    if (typeof item !== 'object' || item === null) return false;
    const { id, kind, context, original, changed } = item as Record<string, unknown>;
    return [id, context, original, changed].every((v) => typeof v === 'string' && v !== '') && (KINDS as readonly unknown[]).includes(kind);
  };
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(valid)) throw new Error(`${String(file)}: not a list of plant pool items`);
  return raw;
}

export interface PlantOptions {
  readonly pool: readonly PoolItem[];
  /** `--plants-per-language` (default 3). */
  readonly perLanguage: number;
  /** In [0, 1): the synthetic keys' letters and the plants' places. Injected, so a test's run is deterministic. */
  readonly random: () => number;
}

export const PLANTS_PER_LANGUAGE = 3;

export interface Plant {
  readonly key: string;
  readonly item: PoolItem;
}

export interface PlantOutcome {
  readonly caught: number;
  readonly missed: number;
  readonly caughtByCorrection: number;
}

/** One run's plants: every synthetic key it drew, and each language's outcomes in this run. */
export interface PlantRun {
  readonly options: PlantOptions;
  readonly planted: Map<string, Plant>;
  readonly outcomes: Map<string, PlantOutcome>;
}

export const plantRun = (options: PlantOptions): PlantRun => ({
  options,
  planted: new Map(),
  outcomes: new Map(),
});

/** Whether `tag` is planted: Tiers 2–3. */
export const plantsFor = (tag: string): boolean => (getLanguage(tag)?.tier ?? 0) >= 2;

const ledgerKey = (tag: string): string => `plants:${tag}`;

/** `tag`'s accumulated counts, one entry per translator cell. */
export const countsOf = (lock: Lock, tag: string): readonly CellTotals[] => (lock.ledger[ledgerKey(tag)]?.['cells'] as CellTotals[] | undefined) ?? [];

/** Where `tag`'s next plant starts in the pool: its accumulated plant count, over all its cell entries. */
export const plantOffset = (lock: Lock, tag: string): number =>
  countsOf(lock, tag).reduce((n, c) => n + Number(c['caught'] ?? 0) + Number(c['missed'] ?? 0), 0);

/** A synthetic key in `feature`, redrawn while it equals a product key or an earlier plant's. */
function syntheticKey(run: PlantRun, feature: string, productKeys: ReadonlySet<string>): string {
  for (;;) {
    let letters = '';
    for (let i = 0; i < 8; i += 1) letters += String.fromCharCode(97 + Math.floor(run.options.random() * 26));
    const key = `${feature}.${letters}`;
    if (!productKeys.has(key) && !run.planted.has(key)) return key;
  }
}

/** What `insertPlants` takes: the language, its needed units, its batching and every key of the product. */
export interface PlantInput {
  readonly tag: string;
  readonly units: readonly Unit[];
  readonly batching: BatchOptions;
  /** The English catalog's keys, which no synthetic key may equal. */
  readonly productKeys: ReadonlySet<string>;
}

/**
 * `tag`'s batches with its plants mixed in: `perLanguage` of them, never more than the real keys, taken in pool order
 * from `plantOffset`, spread over the plant-free batches (none carrying more plants than real keys), each placed after
 * a real key of its batch in that key's feature. The units are then batched again, so a plant adds a call only where
 * it takes a batch past the budget; it is priced as the sentence it is, its bytes times the language's ratio.
 */
export function insertPlants(run: PlantRun, lock: Lock, input: PlantInput): Batch[] {
  const first = batches(input.units, input.batching);
  if (!plantsFor(input.tag) || first.length === 0) return first;
  const { pool, perLanguage, random } = run.options;
  const total = Math.min(perLanguage, input.units.length);
  const offset = plantOffset(lock, input.tag);
  const load = first.map(() => 0);
  const after = new Map<string, Unit[]>();
  for (let j = 0, b = 0; j < total; j += 1, b += 1) {
    while ((load[b % first.length] as number) >= (first[b % first.length] as Batch).units.length) b += 1;
    const batch = first[b % first.length] as Batch;
    load[b % first.length] = (load[b % first.length] as number) + 1;
    const anchor = batch.units[Math.floor(random() * batch.units.length)] as Unit;
    const item = pool[(offset + j) % pool.length] as PoolItem;
    const key = syntheticKey(run, featureOf(anchor.key), input.productKeys);
    run.planted.set(key, { key, item });
    after.set(anchor.key, [...(after.get(anchor.key) ?? []), { key, english: { message: item.changed, context: item.context } }]);
  }
  return batches(
    input.units.flatMap((u) => [u, ...(after.get(u.key) ?? [])]),
    input.batching,
  );
}
