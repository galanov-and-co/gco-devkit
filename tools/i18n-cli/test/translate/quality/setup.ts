/**
 * What the quality-check tests share: the seed pool as the drill keeps it, a seeded random source, and a tier3 run
 * (fr Tier 0, uz Tier 1 with uz-Cyrl by table, ace and gn Tier 3) with the checks on.
 */
import path from 'node:path';

import { readLock } from '../../../src/lock/format.js';
import type { Lock } from '../../../src/lock/format.js';
import { LOCK_FILE } from '../../../src/product.js';
import { fakeClient } from '../../../src/translate/client.js';
import type { FakeClient, FakeScript } from '../../../src/translate/client.js';
import { loadPool } from '../../../src/translate/quality/plants.js';
import type { PlantOptions } from '../../../src/translate/quality/plants.js';
import { translate } from '../../../src/translate/run.js';
import type { QualityOptions, RunOptions, RunResult } from '../../../src/translate/run.js';
import { copyFixture, runSync } from '../../helpers.js';
import { CELLS, fakeLid, KEEP } from '../prompts.js';

export const POOL = loadPool(path.join(import.meta.dirname, '..', '..', '..', 'drill', 'plants.json'));

/** A deterministic source in [0, 1) (mulberry32). */
export function seeded(seed = 1): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const plantOptions = (perLanguage = 3, random = seeded()): PlantOptions => ({ pool: POOL, perLanguage, random });

/** Both checks on, with the seed pool and a fresh seeded source. */
export const both = (extra: Partial<QualityOptions> = {}): QualityOptions => ({ errorReports: true, plants: plantOptions(), ...extra });

export function synced(fixture = 'tier3'): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

export const lockOf = (root: string): Lock => readLock(path.join(root, LOCK_FILE));

export interface QualityRun {
  readonly root: string;
  readonly client: FakeClient;
  readonly lid: ReturnType<typeof fakeLid>;
  readonly result: RunResult;
}

/** One run on `root` with a fake scripted by `script`, and `options` over the default cells and a fake identifier. */
export async function runOn(root: string, script: FakeScript = {}, options: Partial<RunOptions> = {}): Promise<QualityRun> {
  const client = fakeClient({ keep: KEEP, ...script });
  const lid = fakeLid();
  const result = await translate(root, { client, cells: CELLS, lid, ...options });
  return { root, client, lid, result };
}

/** Every plant key a run's requests carried: the keys of its translate items that English does not have. */
export function plantKeysOf(client: FakeClient, english: readonly string[]): string[] {
  const known = new Set(english);
  return [...new Set(client.requests.filter((r) => r.kind === 'translate').flatMap((r) => r.items.map((i) => i.key)).filter((k) => !known.has(k)))];
}
