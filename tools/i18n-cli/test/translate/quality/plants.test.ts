import { readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { emptyLock } from '../../../src/lock/format.js';
import { estimate, outputRatio } from '../../../src/translate/batch.js';
import { fakeTranslation } from '../../../src/translate/client.js';
import type { ReviewAnswer, ReviewItem, ReviewRequest } from '../../../src/translate/client.js';
import type { Ledger } from '../../../src/translate/budget.js';
import { insertPlants, plantOffset, plantRun } from '../../../src/translate/quality/plants.js';
import type { Unit } from '../../../src/translate/plan.js';
import { read, readJson, writeJson } from '../../helpers.js';
import { killDuringPlants } from '../killer.js';
import { KEEP, RETRY } from '../prompts.js';
import { both, lockOf, plantKeysOf, plantOptions, POOL, runOn, synced } from './setup.js';

type English = Record<string, { message: string; context: string }>;
const englishKeys = (root: string): string[] => Object.keys(readJson<English>(root, 'i18n/en.json'));
const plantsOnly = () => ({ quality: { plants: plantOptions() } });

/** A reviewer that answers each plant with `plant` and passes every real key. */
const onPlants = (root: string, plant: (item: ReviewItem) => ReviewAnswer['items'][number]) => {
  const known = new Set(englishKeys(root));
  return (item: ReviewItem, _request: ReviewRequest) => (known.has(item.key) ? { key: item.key, result: 'pass' as const } : plant(item));
};
const correcting = (item: ReviewItem) => ({ key: item.key, result: 'corrected' as const, message: `${item.translation}!`, reason: 'says the opposite' });

describe('plants: outcomes', () => {
  it('a reviewer that passes everything misses every plant: caught 0 on each Tier 2–3 language, none on Tiers 0–1', async () => {
    const { result } = await runOn(synced(), {}, plantsOnly());
    for (const tag of ['ace', 'gn']) expect(result.languages[tag]?.plants?.run).toEqual({ caught: 0, missed: 3, caughtByCorrection: 0 });
    for (const tag of ['fr', 'uz']) expect(result.languages[tag]?.plants).toBeUndefined();
  });

  it('a reviewer that corrects every plant misses none', async () => {
    const root = synced();
    const { result } = await runOn(root, { review: onPlants(root, correcting) }, plantsOnly());
    for (const tag of ['ace', 'gn']) expect(result.languages[tag]?.plants?.run).toEqual({ caught: 3, missed: 0, caughtByCorrection: 3 });
  });

  it('a plant the translator leaves out is missed: counted, reported with a null translation, and the pool moves on', async () => {
    const root = synced();
    const known = new Set(englishKeys(root));
    const translate = (item: { key: string; english: string }, request: { language: string }) =>
      known.has(item.key) ? { message: fakeTranslation(item.english, request.language, KEEP) } : undefined;
    const report: Record<string, unknown>[] = [];
    const { client, result } = await runOn(root, { translate }, { quality: { plants: plantOptions(), report: { write: (r) => void report.push(r) } } });
    for (const tag of ['ace', 'gn']) {
      expect(result.languages[tag]?.plants?.run).toEqual({ caught: 0, missed: 3, caughtByCorrection: 0 });
      expect(result.languages[tag]?.plants?.total).toEqual({ caught: 0, missed: 3, caughtByCorrection: 0 });
      const records = report.filter((r) => r['type'] === 'plant' && r['language'] === tag);
      expect(records.map((r) => [r['translation'], r['caught']])).toEqual([[null, false], [null, false], [null, false]]);
    }
    const reviewed = client.requests.filter((r) => r.kind === 'review').flatMap((r) => r.items.map((i) => i.key));
    expect(reviewed.filter((key) => !known.has(key))).toEqual([]);
    for (const tag of ['ace', 'gn']) expect(plantOffset(lockOf(root), tag)).toBe(3);
  });

  it("a plant's doubt note is not listed: only the product's keys reach the summary", async () => {
    const root = synced();
    const known = new Set(englishKeys(root));
    const translate = (item: { key: string; english: string }, request: { language: string }) => ({ message: fakeTranslation(item.english, request.language, KEEP), doubt: 'ambiguous' });
    const { result } = await runOn(root, { translate }, plantsOnly());
    for (const tag of ['ace', 'gn']) {
      const keys = result.languages[tag]?.doubts?.map((d) => d.key) ?? [];
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.filter((key) => !known.has(key))).toEqual([]);
    }
  });

  it('a pass with one minor span is a miss; a pass with a major span on it is a catch, not by correction', async () => {
    const minorRoot = synced();
    const minor = await runOn(minorRoot, { review: onPlants(minorRoot, (i) => ({ key: i.key, result: 'pass', errors: [{ severity: 'minor', category: 'style', span: '' }] })) }, { quality: both() });
    expect(minor.result.languages['gn']?.plants?.run).toEqual({ caught: 0, missed: 3, caughtByCorrection: 0 });
    const majorRoot = synced();
    const major = await runOn(majorRoot, { review: onPlants(majorRoot, (i) => ({ key: i.key, result: 'pass', errors: [{ severity: 'major', category: 'accuracy', span: '' }] })) }, { quality: both() });
    expect(major.result.languages['gn']?.plants?.run).toEqual({ caught: 3, missed: 0, caughtByCorrection: 0 });
  });
});

describe('plants: split out before anything else sees the batch', () => {
  it('a reviewer that corrects every plant makes the plant-free run\'s calls, signals and language-ID passages', async () => {
    const free = await runOn(synced());
    const root = synced();
    const planted = await runOn(root, { review: onPlants(root, correcting) }, plantsOnly());
    expect(planted.client.requests).toHaveLength(free.client.requests.length);
    expect(lockOf(planted.root).languages).toEqual(lockOf(free.root).languages);
    expect(free.lid.texts.length).toBeGreaterThan(0);
    expect(planted.lid.texts).toEqual(free.lid.texts);
  });

  it('no plant key or text is in a catalog, a lockfile entry or any brief\'s sibling context; the translate requests carry every plant', async () => {
    const root = synced();
    const { client } = await runOn(root, { review: onPlants(root, correcting) }, plantsOnly());
    const keys = plantKeysOf(client, englishKeys(root));
    expect(keys).toHaveLength(6);
    const plants = client.requests.filter((r) => r.kind === 'translate').flatMap((r) => r.items.filter((i) => keys.includes(i.key)).map((i) => ({ key: i.key, tag: r.language, english: i.english })));
    const texts = plants.flatMap((p) => {
      const item = POOL.find((x) => x.changed === p.english);
      expect(item).toBeDefined();
      return [p.key, item?.original as string, item?.changed as string, fakeTranslation(p.english, p.tag, KEEP)];
    });
    const siblings = client.requests.map((r) => /# Other text of the same screens\n([\s\S]*?)(?=\n# |$)/.exec(r.prompt)?.[1] ?? '');
    const catalogs = readdirSync(path.join(root, 'i18n')).filter((f) => f.endsWith('.json')).map((f) => read(root, `i18n/${f}`));
    const entries = JSON.stringify(lockOf(root).entries);
    for (const text of texts) {
      for (const haystack of [...catalogs, entries, ...siblings]) expect(haystack).not.toContain(text);
    }
    // Control: the same scan over the whole translate requests finds each plant, key and changed English.
    const requests = JSON.stringify(client.requests.filter((r) => r.kind === 'translate'));
    for (const plant of plants) {
      expect(requests).toContain(plant.key);
      expect(requests).toContain(JSON.stringify(plant.english));
    }
  });

  it('the first review sees each plant\'s original English beside its translation; re-reviews and retries carry none', async () => {
    const root = synced();
    const known = new Set(englishKeys(root));
    const review = (item: ReviewItem, request: ReviewRequest) =>
      request.language === 'gn' && item.key === 'home.greeting' && request.cell.row === 'high-intelligence'
        ? { key: item.key, result: 'corrected' as const, message: item.translation, reason: 'stiff' }
        : { key: item.key, result: 'pass' as const };
    const { client } = await runOn(root, { review }, { ...plantsOnly(), retry: RETRY });
    const gn = client.requests.filter((r) => r.language === 'gn');
    const firstReview = gn.find((r) => r.kind === 'review');
    const plantItems = firstReview?.items.filter((i) => !known.has(i.key)) ?? [];
    expect(plantItems.map((i) => i.english).every((e) => POOL.some((p) => p.original === e))).toBe(true);
    expect(plantItems).toHaveLength(3);
    const later = gn.slice(gn.indexOf(firstReview as (typeof gn)[number]) + 1);
    expect(later.length).toBeGreaterThan(1);
    for (const request of later) expect(request.items.filter((i) => !known.has(i.key))).toEqual([]);
  });
});

describe('plants: placement and rotation', () => {
  it('a synthetic key equal to a product key is redrawn; a batch of one real key carries one plant', () => {
    const letters = (word: string): number[] => [...word].map((ch) => (ch.charCodeAt(0) - 97 + 0.5) / 26);
    const sequence = [0, ...letters('greeting'), ...letters('abcdefgh')];
    const random = () => sequence.shift() ?? 0;
    const run = plantRun({ pool: POOL, perLanguage: 3, random });
    const unit: Unit = { key: 'home.greeting', english: { message: 'Hello, {name}!', context: 'c' } };
    const planned = insertPlants(run, emptyLock(), { tag: 'gn', units: [unit], batching: { ratio: 0.62 }, productKeys: new Set(['home.greeting', 'home.title']) });
    expect(planned.flatMap((b) => b.units.map((u) => u.key))).toEqual(['home.greeting', 'home.abcdefgh']);
    expect([...run.planted.keys()]).toEqual(['home.abcdefgh']);
  });

  it('a second run plants pool items 4–6 after a first judged items 1–3', async () => {
    const root = synced();
    const first = await runOn(root, {}, { ...plantsOnly(), only: ['gn'] });
    const en = readJson<English>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    (en['seo.home.title'] as { message: string }).message = 'Bedtime stories for each night';
    (en['legal.terms'] as { message: string }).message = 'Read the <link>terms</link> before you begin.';
    writeJson(root, 'i18n/en.json', en);
    const second = await runOn(root, {}, { ...plantsOnly(), only: ['gn'] });
    const planted = (client: typeof first.client) =>
      client.requests.filter((r) => r.kind === 'translate').flatMap((r) => r.items.flatMap((i) => POOL.filter((p) => p.changed === i.english).map((p) => p.id)));
    expect(new Set(planted(first.client))).toEqual(new Set(POOL.slice(0, 3).map((p) => p.id)));
    expect(new Set(planted(second.client))).toEqual(new Set(POOL.slice(3, 6).map((p) => p.id)));
  });
});

describe('plants: spend', () => {
  it('each call\'s ledger record carries its plant count', async () => {
    const spend = { goAhead: 'g', maxCalls: 100, maxOutputTokens: 1_000_000 };
    const { root } = await runOn(synced(), {}, { ...plantsOnly(), spend });
    const log = (lockOf(root).ledger['g'] as Ledger).log;
    expect(log.map((c) => [c.kind, c.language, c.plants])).toEqual([
      ['translate', 'fr', 0],
      ['review', 'fr', 0],
      ['translate', 'uz', 0],
      ['review', 'uz', 0],
      ['translate', 'ace', 3],
      ['review', 'ace', 3],
      ['translate', 'gn', 3],
      ['review', 'gn', 3],
    ]);
  });

  it('a plant-carrying translate call killed after its reserve leaves its estimate on disk, the plants priced in', async () => {
    const root = synced();
    const out = await killDuringPlants(root, 5, { goAhead: 'g', maxCalls: 100, maxOutputTokens: 1_000_000 });
    const items = JSON.parse(/^items (.*)$/m.exec(out)?.[1] ?? '[]') as { key: string; english: string }[];
    const real = new Set(englishKeys(root));
    const record = (lockOf(root).ledger['g'] as Ledger).log.at(-1);
    expect(record).toMatchObject({ kind: 'translate', language: 'ace', estimated: true, plants: 3 });
    expect(items.filter((i) => !real.has(i.key))).toHaveLength(3);
    const priced = (list: typeof items) => list.reduce((n, i) => n + estimate(i.english, outputRatio('ace')), 0);
    expect(record?.outputTokens).toBe(priced(items));
    expect(record?.outputTokens).toBeGreaterThan(priced(items.filter((i) => real.has(i.key))));
  });

  it('plants that take a run past --max-output-tokens stop it at the cap like any other output', async () => {
    const free = await runOn(synced(), {}, { spend: { goAhead: 'g', maxCalls: 100, maxOutputTokens: 1_000_000 } });
    const log = (lockOf(free.root).ledger['g'] as Ledger).log;
    const cap = (lockOf(free.root).ledger['g'] as Ledger).outputTokens - (log.at(-1)?.outputTokens as number) + 1;
    const capped = { goAhead: 'g', maxCalls: 100, maxOutputTokens: cap };
    expect((await runOn(synced(), {}, { spend: capped })).result.aborted).toBeUndefined();
    const planted = await runOn(synced(), {}, { ...plantsOnly(), spend: capped });
    expect(planted.result.aborted).toMatch(/^go-ahead g is spent: /);
    const ledger = lockOf(planted.root).ledger['g'] as Ledger;
    expect(ledger.outputTokens).toBeGreaterThanOrEqual(cap);
    expect(ledger.calls).toBeLessThan(log.length);
  });
});
