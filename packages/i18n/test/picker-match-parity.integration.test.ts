/**
 * The lean matcher equals the registry matcher: `leanMatch(requested, writeMatchTable(set)) ?? 'en'` is
 * `match(requested, set, { mode: 'production' })` for every request, at each of the four tier sets. The grid is
 * exhaustive (`src/build/picker-table.ts` gives the argument); the registry tags, the browser tags, the lists and the
 * seeded random lists test the argument itself. Held under 10 seconds in CI by trimming the random lists, never the
 * grid.
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { SENTINEL_REGION, SENTINEL_SCRIPT, UNNAMED_REGION, UNNAMED_SCRIPT, matchGrid, writeMatchTable } from '../src/build/picker-table.js';
import { leanMatch } from '../src/picker/match.js';
import { LANGUAGES, PSEUDO_LOCALES } from '../src/registry/languages.js';
import { match } from '../src/registry/match.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REGISTRY = [...LANGUAGES.map((language) => language.code), ...PSEUDO_LOCALES.map((pseudo) => pseudo.code)];

/** Tags browsers send, the malformed and the aliased among them. */
const BROWSER = [
  'en-US', 'en-GB', 'pt-BR', 'pt-PT', 'zh-CN', 'zh-TW', 'zh-HK', 'zh-Hant', 'zh-Hans-SG', 'sr-Latn', 'sr-Cyrl-RS',
  'no', 'nb', 'nn', 'iw', 'in', 'ji', 'tl', 'fil', 'es-419', 'es-MX', 'de-CH', 'gsw', 'fr-CA', 'ar-EG', 'he',
  'hi-Latn', 'ku', 'ckb', 'ms-Arab', 'az-Arab', 'mn-Mong', 'und', 'x-foo', '', 'zh', 'zh-SG', 'zh-MO', 'zh-Hant-MO',
  'pt-AO', 'pt-MZ', 'pt-US', 'en-IN', 'en-AU', 'en-001', 'en-150', 'es-ES', 'es-US', 'fr-HT', 'ht', 'sh', 'mo',
  'ro-MD', 'yue', 'yue-Hant', 'pa-PK', 'pa-Arab', 'kk-CN', 'uz-Arab', 'uz-Cyrl', 'sr', 'sr-ME', 'bs-Cyrl', 'mni',
  'mni-Beng', 'ku-Arab', 'kmr', 'sd-Deva', 'ks-Deva', 'EN-us', 'en_US', '*', 'english', ' de ', 'de-DE-u-co-phonebk',
  'de-1996', 'en-US-x-twain', 'en-XA', 'ar-XB', 'ar-Arab-XB', 'qaa', 'zz', 'en-Zzzz', 'en-ZZ', 'cnr', 'cnr-US',
  'cnr-999', 'cnr-Latn-US', 'cnr-Cyrl-AQ', 'sr-Qaaa-US', 'zh-Qaaa-TW',
];

/** Preference lists whose answer turns on order or on the second pass. */
const LISTS = [
  ['fr-CA', 'en'], ['hi-Latn', 'fr'], ['x-foo', 'de'], ['ht', 'es'], ['ku-Arab', 'ar'], ['', 'ja'], ['pt-AO', 'pt-BR'],
  ['gsw', 'de-CH', 'en'], ['no', 'sv', 'en'], ['sr-Latn', 'hr', 'en'], ['und', 'en-GB'], ['mn-Mong', 'ru'],
  ['hi-Latn', 'ht'], ['ht', 'hi-Latn'], ['xx', 'yy', 'zz'],
];

/** Lists of 1–4 tags drawn from the registry and browser tags by a fixed LCG, so every run tests the same lists. */
const RANDOM_LISTS = 5_000;
function randomLists(count: number): string[][] {
  const pool = [...REGISTRY, ...BROWSER];
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(4) }, () => pool[next(pool.length)] ?? ''),
  );
}

/** The whole file is held under 10 s in CI; one tier set may take no more than that alone. */
const PARITY_TIMEOUT_MS = 10_000;

const GRID = matchGrid();
/** The grid again with each sentinel spelled as a script or region the data never names, as a browser would send it. */
const RESPELLED = GRID.map((tag) =>
  tag.replace(`-${SENTINEL_SCRIPT}`, `-${UNNAMED_SCRIPT}`).replace(new RegExp(`-${SENTINEL_REGION}$`), `-${UNNAMED_REGION}`),
);
const CASES: readonly (readonly [string, readonly string[][]])[] = [
  ['registry tags', REGISTRY.map((tag) => [tag])],
  ['browser tags', BROWSER.map((tag) => [tag])],
  ['preference lists', LISTS],
  ['grid', GRID.map((tag) => [tag])],
  ['grid, sentinels respelled', RESPELLED.map((tag) => [tag])],
  ['random lists', randomLists(RANDOM_LISTS)],
];

describe('the lean matcher against match() in production', () => {
  it('covers the grid the data names, every registry tag and the recorded case counts', () => {
    expect([REGISTRY.length, BROWSER.length, LISTS.length]).toEqual([193, 91, 15]);
    expect(GRID.length).toBeGreaterThan(6000);
  });

  for (const maxTier of [0, 1, 2, 3]) {
    it(`gives match()'s answer for every case at tiers 0–${maxTier}`, () => {
      const declared = LANGUAGES.filter((language) => language.tier <= maxTier).map((language) => language.code);
      const table = writeMatchTable(declared);
      const mismatches: string[] = [];
      for (const [name, lists] of CASES) {
        for (const requested of lists) {
          const expected = match(requested, declared, { mode: 'production' });
          const got = leanMatch(requested, table) ?? 'en';
          if (got !== expected) mismatches.push(`${name} ${JSON.stringify(requested)}: ${got}, not ${expected}`);
        }
      }
      expect(mismatches).toEqual([]);
    }, PARITY_TIMEOUT_MS);
  }

  it('imports nothing: the lean matcher carries none of the registry data', async () => {
    const result = await build({
      entryPoints: [path.join(PACKAGE_ROOT, 'src/picker/match.ts')],
      bundle: true,
      write: false,
      metafile: true,
      format: 'esm',
      logLevel: 'silent',
    });
    expect(Object.keys(result.metafile.inputs)).toEqual([path.relative(process.cwd(), path.join(PACKAGE_ROOT, 'src/picker/match.ts'))]);
  });
});
