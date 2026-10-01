/**
 * Planted errors (phase-9-translate.md Design "Quality checks"; decisions.md PD-85 item 2), behind
 * `--experimental-quality-checks plants`. On Tiers 2–3, each run mixes `--plants-per-language` items of the
 * devkit's pool (`drill/plants.json`, which the build copies to `dist/quality/plants.json`) among a language's real
 * keys: the changed English under a synthetic key shaped like the batch's own (`<feature>.<8 letters>`), spread over
 * the first-pass translate calls, never in any key's sibling context. The first review of its batch sees the original
 * English beside the translation, so a faithful translation of the change is an error the reviewer should find.
 *
 * A plant is caught when that review does not pass it (`judge`): a correction, or another check's finding on it; a
 * pass is a miss, and so is a plant the translator left out, which no review sees (`missOmitted`). `run.ts` splits the
 * plants out right after parsing that review, so nothing downstream (disputes,
 * re-reviews, language-ID, retries, the PD-15 signals, the catalogs, the lockfile entries) sees them. The counts
 * accumulate in the lockfile's ledger section per translator cell (`plants:<tag>`), which `lock import` drops.
 */
import { readFileSync } from 'node:fs';

import { getLanguage } from '@galanov-and-co/i18n/registry';

import type { LedgerRecord, Lock, ModelCell } from '../../lock/format.js';
import { batches, featureOf } from '../batch.js';
import type { Batch, BatchOptions } from '../batch.js';
import type { ReviewAnswer, ReviewItem } from '../client.js';
import type { Unit } from '../plan.js';
import { addToCell, countingCells } from '../qualify.js';
import type { CellTotals } from '../qualify.js';
// quality-check: error-reports
import type { ErrorSpan } from './error-report.js';
import { characters } from './report.js';
import type { QualityReport } from './report.js';

export const PLANTS = 'plants';

export const KINDS = ['negation', 'number', 'entity', 'dropped-clause'] as const;

/** One pool item: the original English, its changed form, the change kind and a context for the translator. */
export interface PoolItem {
  readonly id: string;
  readonly kind: (typeof KINDS)[number];
  readonly context: string;
  readonly original: string;
  readonly changed: string;
}

/** The pool a built package reads: `dist/quality/plants.json`, beside `dist/translate/`. */
export const DEFAULT_POOL = new URL('../../quality/plants.json', import.meta.url);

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

/** The plants among `items`: a call's `plants: n`. */
export const plantCount = (run: PlantRun, items: readonly { readonly key: string }[]): number => items.filter((i) => run.planted.has(i.key)).length;

/** A review item as the first review sees it: a plant's English is the original. */
export const reviewEnglish = (run: PlantRun, item: ReviewItem): ReviewItem => {
  const plant = run.planted.get(item.key);
  return plant === undefined ? item : { ...item, english: plant.item.original };
};

/** A plant's first review: its answer, and each other check's findings on it. */
export interface PlantReview {
  readonly answer: ReviewAnswer['items'][number] | undefined;
  // quality-check: error-reports
  readonly spans?: readonly ErrorSpan[];
}

/** One plant's outcome from its first review. */
export function judge(review: PlantReview): { caught: boolean; caughtByCorrection: boolean } {
  const byCorrection = review.answer?.result === 'corrected';
  let caught = byCorrection;
  // quality-check: error-reports
  // A `major` or `critical` error span catches it; `minor` spans alone do not.
  if ((review.spans ?? []).some((s) => s.severity !== 'minor')) caught = true;
  return { caught, caughtByCorrection: byCorrection };
}

/** What `splitPlants` takes: the first review's batch, its answers, the translator's cell and the report. */
export interface Split<T> {
  readonly tag: string;
  readonly cell: ModelCell;
  /** The batch's states; the plants are removed from it in place. */
  readonly states: T[];
  readonly answers: ReadonlyMap<string, ReviewAnswer['items'][number]>;
  // quality-check: error-reports
  readonly spans?: ReadonlyMap<string, readonly ErrorSpan[]>;
  readonly report?: QualityReport;
}

/**
 * Judges the plants of a first review and removes them from `split.states`, before anything else sees the batch;
 * adds their outcomes to the language's ledger counts on the translator's cell and to this run's.
 */
export function splitPlants<T extends { readonly unit: { readonly key: string }; readonly current: string }>(run: PlantRun, lock: Lock, split: Split<T>): void {
  const add = { caught: 0, missed: 0, caughtByCorrection: 0 };
  for (let i = split.states.length - 1; i >= 0; i -= 1) {
    const state = split.states[i] as T;
    const plant = run.planted.get(state.unit.key);
    if (plant === undefined) continue;
    split.states.splice(i, 1);
    const outcome = judge({
      answer: split.answers.get(plant.key),
      // quality-check: error-reports
      ...(split.spans === undefined ? {} : { spans: split.spans.get(plant.key) ?? [] }),
    });
    add.caught += outcome.caught ? 1 : 0;
    add.missed += outcome.caught ? 0 : 1;
    add.caughtByCorrection += outcome.caughtByCorrection ? 1 : 0;
    const { id, kind } = plant.item;
    split.report?.write({ type: 'plant', language: split.tag, key: plant.key, id, kind, translation: state.current, characters: characters(state.current), ...outcome });
  }
  addOutcomes(run, lock, split.tag, split.cell, add);
}

/** Adds `add` to `tag`'s outcomes in this run and to its ledger counts on the translator's `cell`. */
function addOutcomes(run: PlantRun, lock: Lock, tag: string, cell: ModelCell, add: PlantOutcome): void {
  if (add.caught + add.missed === 0) return;
  const before = run.outcomes.get(tag) ?? { caught: 0, missed: 0, caughtByCorrection: 0 };
  run.outcomes.set(tag, { caught: before.caught + add.caught, missed: before.missed + add.missed, caughtByCorrection: before.caughtByCorrection + add.caughtByCorrection });
  lock.ledger[ledgerKey(tag)] = { cells: addToCell(countsOf(lock, tag), cell, { ...add }) } as unknown as LedgerRecord;
}

/**
 * Counts each plant the translator left out of its answer as missed on the translator's cell, reported with a null
 * translation: no review sees it, and it still takes its place in the pool's rotation.
 */
export function missOmitted(run: PlantRun, lock: Lock, omitted: { readonly tag: string; readonly cell: ModelCell; readonly keys: readonly string[]; readonly report?: QualityReport }): void {
  let missed = 0;
  for (const key of omitted.keys) {
    const plant = run.planted.get(key);
    if (plant === undefined) continue;
    missed += 1;
    const { id, kind } = plant.item;
    omitted.report?.write({ type: 'plant', language: omitted.tag, key, id, kind, translation: null, characters: 0, caught: false, caughtByCorrection: false });
  }
  addOutcomes(run, lock, omitted.tag, omitted.cell, { caught: 0, missed, caughtByCorrection: 0 });
}

/** `tag`'s counts over the entries that count (`countingCells`), with each counting cell's own; undefined when none. */
export function plantCounts(lock: Lock, tag: string): (PlantOutcome & { readonly cells: readonly (ModelCell & PlantOutcome)[] }) | undefined {
  const counting = countingCells(countsOf(lock, tag), lock.entries[tag] ?? {});
  if (counting.length === 0) return undefined;
  const cells = counting.map((c) => ({
    row: c.row,
    provider: c.provider,
    model: c.model,
    caught: Number(c['caught'] ?? 0),
    missed: Number(c['missed'] ?? 0),
    caughtByCorrection: Number(c['caughtByCorrection'] ?? 0),
  }));
  const sum = (field: keyof PlantOutcome): number => cells.reduce((n, c) => n + c[field], 0);
  return { caught: sum('caught'), missed: sum('missed'), caughtByCorrection: sum('caughtByCorrection'), cells };
}
