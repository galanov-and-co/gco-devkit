/**
 * The drill sample's batches (phase-12-drill.md "Pricing", decisions.md PD-122), from the tool's own `batches()` and
 * `insertPlants()`: the sample alone, and with 20 plants on a Tier 2–3 language, at script group A's ratio (0.62) and
 * group B's (1.86). A plant joins a random anchor's feature, so the plants' count is taken over 1,000 seeded draws.
 *
 * `pnpm exec tsx drill/batches.ts` prints the counts and each batch's estimated output tokens, as JSON.
 */
import { emptyLock } from '../src/lock/format.js';
import { batches, estimate } from '../src/translate/batch.js';
import type { Batch } from '../src/translate/batch.js';
import type { Unit } from '../src/translate/plan.js';
import { insertPlants, loadPool, plantRun } from '../src/translate/quality/plants.js';
import { PLANTS, readSample } from './sizes.js';

const RATIOS = { A: 0.62, B: 1.86 } as const;
const DRAWS = 1000;
const PLANTS_PER_LANGUAGE = 20;

/** mulberry32: a seeded uniform draw, so the counts are repeatable. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sizes = (bs: readonly Batch[], ratio: number): number[] => bs.map((b) => b.units.reduce((n, u) => n + estimate(u.english.message, ratio), 0));

if (import.meta.url === `file://${process.argv[1]}`) {
  const units = Object.entries(readSample()).map(([key, english]) => ({ key, english })) as unknown as Unit[];
  const pool = loadPool(PLANTS);
  const lock = emptyLock();
  const out = Object.fromEntries(
    Object.entries(RATIOS).map(([group, ratio]) => {
      const plain = batches(units, { ratio });
      const counts: Record<number, number> = {};
      let example: Batch[] = [];
      for (let seed = 1; seed <= DRAWS; seed += 1) {
        const run = plantRun({ pool, perLanguage: PLANTS_PER_LANGUAGE, random: seeded(seed) });
        const planted = insertPlants(run, lock, { tag: 'gn', units, batching: { ratio }, productKeys: new Set(units.map((u) => u.key)) });
        counts[planted.length] = (counts[planted.length] ?? 0) + 1;
        if (seed === 1) example = planted;
      }
      return [
        group,
        {
          ratio,
          sample: { batches: plain.length, tokens: sizes(plain, ratio), features: plain.map((b) => b.features) },
          withPlants: { draws: DRAWS, batchesByCount: counts, seed1Tokens: sizes(example, ratio) },
        },
      ];
    }),
  );
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}
