/**
 * The drill sample's sizes (phase-12-drill.md step 1, Design "Pricing" and "Arms"): each unit's UTF-8 English bytes,
 * and its English words as the tool's error reports count them (`wordsOf`: each ICU argument one word, a plural or
 * select read on its `other` branch). A sentence-length unit has at least 10 words; the arms judge only those.
 *
 * `pnpm exec tsx drill/sizes.ts` prints every unit and plant with the totals, as JSON.
 */
import { readFileSync } from 'node:fs';

import type { SourceCatalog } from '@galanov-and-co/i18n/build';

import { wordsOf } from './spans.js';
import { loadPool } from './plant-pool.js';
import type { PoolItem } from './plant-pool.js';

export const SAMPLE = new URL('./sample/i18n/en.json', import.meta.url);
export const PLANTS = new URL('./plants.json', import.meta.url);

/** A sentence-length unit: at least this many English words (Design "Arms"). */
export const SENTENCE_WORDS = 10;
export const isSentenceLength = (words: number): boolean => words >= SENTENCE_WORDS;

export const CATEGORIES = ['label', 'error', 'plural-select', 'marketing', 'article'] as const;
export type Category = (typeof CATEGORIES)[number];

/** The sample's category of a key, from its feature: labels and buttons span four features. */
export function categoryOf(key: string): Category {
  const feature = key.slice(0, key.indexOf('.'));
  if (['nav', 'actions', 'fields', 'status'].includes(feature)) return 'label';
  if (feature === 'errors') return 'error';
  if (feature === 'counts') return 'plural-select';
  if (feature === 'marketing' || feature === 'article') return feature;
  throw new Error(`${key}: no sample category for feature "${feature}"`);
}

export interface UnitSize {
  readonly key: string;
  readonly category: Category;
  readonly bytes: number;
  readonly words: number;
  readonly sentenceLength: boolean;
}

export const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

export function unitSizes(en: SourceCatalog): UnitSize[] {
  return Object.entries(en).map(([key, entry]) => {
    const words = wordsOf(entry.message);
    return { key, category: categoryOf(key), bytes: bytesOf(entry.message), words, sentenceLength: isSentenceLength(words) };
  });
}

export interface PlantSize {
  readonly id: string;
  readonly kind: PoolItem['kind'];
  /** The changed English, which the translator gets. */
  readonly bytes: number;
  readonly words: number;
  /** The original English, which the review and the quality report carry. */
  readonly originalBytes: number;
  readonly originalWords: number;
}

export const plantSizes = (pool: readonly PoolItem[]): PlantSize[] =>
  pool.map((p) => ({
    id: p.id,
    kind: p.kind,
    bytes: bytesOf(p.changed),
    words: wordsOf(p.changed),
    originalBytes: bytesOf(p.original),
    originalWords: wordsOf(p.original),
  }));

export const readSample = (): SourceCatalog => JSON.parse(readFileSync(SAMPLE, 'utf8')) as SourceCatalog;

export function summary(units: readonly UnitSize[], plants: readonly PlantSize[]) {
  const sum = (xs: readonly { bytes: number }[]): number => xs.reduce((n, x) => n + x.bytes, 0);
  const byCategory = Object.fromEntries(
    CATEGORIES.map((c) => {
      const of = units.filter((u) => u.category === c);
      return [c, { units: of.length, bytes: sum(of), sentenceLength: of.filter((u) => u.sentenceLength).length }];
    }),
  );
  const ui = units.filter((u) => ['label', 'error', 'plural-select'].includes(u.category));
  return {
    units: units.length,
    bytes: sum(units),
    byCategory,
    uiUnits: ui.length,
    uiMeanBytes: sum(ui) / ui.length,
    sentenceLength: units.filter((u) => u.sentenceLength).length,
    sentenceLengthBytes: sum(units.filter((u) => u.sentenceLength)),
    plants: plants.length,
    plantBytes: sum(plants),
    plantOriginalBytes: plants.reduce((n, p) => n + p.originalBytes, 0),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const units = unitSizes(readSample());
  const plants = plantSizes(loadPool(PLANTS));
  process.stdout.write(`${JSON.stringify({ summary: summary(units, plants), units, plants }, null, 2)}\n`);
}
