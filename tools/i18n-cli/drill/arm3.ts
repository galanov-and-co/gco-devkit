/**
 * The drill's arm 3 (phase-12-drill.md "Quality checks"): MetricX-24 in QE mode scores every sentence-length sample
 * unit and every plant, and flags an item scoring worse than one absolute cutoff, the 90th percentile at the worse
 * (higher) end of the real units' scores pooled over the languages scored. It makes no model call and records flags
 * only. Its qualification effect, limb (d), sends each flagged unit through the option-C retry (`retryFlagged`) and
 * scores the retried translation against the same cutoff; a unit still above it counts as disputed.
 *
 * - `score --root <product> --report <quality report> --languages <tag,…> --variant <large|xl|xxl> --out <json>`
 * - `effect --root <product> --scores <score json> --ledger <lock> --go-ahead <id> --max-calls <n>
 *   --max-output-tokens <n> --languages <tag,…> --out <json>`: the caps are what is left of the go-ahead's.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { messageOf } from '../src/lock/hash.js';
import type { Spend } from '../src/translate/budget.js';
import type { PoolItem } from '../src/translate/quality/plants.js';
import { effectUnits, reportedPlants, retriedOn, retryFlagged, sentenceKeys, Spender, wilsonLower, writeJson } from './arms.js';
import { metricx, VARIANTS } from './metricx.js';
import type { Variant } from './metricx.js';

/** One item arm 3 scores: a real sample unit or a plant, judged against the English it should say. */
export interface ScoredItem {
  readonly language: string;
  readonly source: 'unit' | 'plant';
  /** The unit's key, or the plant's pool id. */
  readonly id: string;
  readonly english: string;
  readonly translation: string;
  readonly score: number;
}

/** The items of `tag` arm 3 scores: its sentence-length units with a translation, then its plants with one. */
export function arm3Items(tag: string, en: SourceCatalog, catalog: TranslationCatalog, pool: readonly PoolItem[], reportText: string): Omit<ScoredItem, 'score'>[] {
  const units = sentenceKeys(en)
    .map((key) => ({ key, translation: messageOf(catalog[key] ?? '') }))
    .filter((u) => u.translation.trim() !== '')
    .map((u) => ({ language: tag, source: 'unit' as const, id: u.key, english: (en[u.key] as SourceCatalog[string]).message, translation: u.translation }));
  const byId = new Map(pool.map((p) => [p.id, p]));
  const plants = reportedPlants(reportText, tag).flatMap((p) => {
    const item = byId.get(p.id);
    return item === undefined || p.translation === null ? [] : [{ language: tag, source: 'plant' as const, id: p.id, english: item.original, translation: p.translation }];
  });
  return [...units, ...plants];
}

/** The 90th percentile of `scores` (linear interpolation between closest ranks); MetricX's worse end is the higher. */
export function cutoffOf(scores: readonly number[]): number {
  if (scores.length === 0) throw new Error('no real unit was scored');
  const sorted = [...scores].sort((a, b) => a - b);
  const at = 0.9 * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (at - low);
}

/** Whether a score is worse than the cutoff. */
export const flags = (score: number, cutoff: number): boolean => score > cutoff;

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      report: { type: 'string' },
      scores: { type: 'string' },
      variant: { type: 'string' },
      ledger: { type: 'string' },
      'go-ahead': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-output-tokens': { type: 'string' },
      languages: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const need = (name: keyof typeof values): string => {
    const value = values[name];
    if (typeof value !== 'string' || value === '') throw new Error(`--${name} is required`);
    return value;
  };
  const mode = positionals[0];
  if (mode !== 'score' && mode !== 'effect') throw new Error('usage: tsx drill/arm3.ts <score|effect> …');
  const root = path.resolve(need('root'));
  const tags = need('languages').split(',').filter((t) => t !== '');
  const en = JSON.parse(readFileSync(path.join(root, 'i18n/en.json'), 'utf8')) as SourceCatalog;
  const catalogOf = (tag: string): TranslationCatalog => JSON.parse(readFileSync(path.join(root, `i18n/${tag}.json`), 'utf8')) as TranslationCatalog;
  const out = path.resolve(need('out'));
  const startedAt = new Date().toISOString();

  if (mode === 'score') {
    const variant = need('variant') as Variant;
    if (!(variant in VARIANTS)) throw new Error(`unknown variant ${variant}`);
    const { loadPool } = await import('../src/translate/quality/plants.js');
    const { PLANTS } = await import('./sizes.js');
    const pool = loadPool(PLANTS);
    const report = readFileSync(need('report'), 'utf8');
    const items = tags.flatMap((tag) => arm3Items(tag, en, catalogOf(tag), pool, report));
    const scorer = await metricx(variant);
    const t0 = performance.now();
    const scores = await scorer.score(items.map((i) => ({ source: i.english, hypothesis: i.translation })));
    const seconds = (performance.now() - t0) / 1000;
    const maxRssBytes = await scorer.maxRssBytes();
    await scorer.close();
    const scored: ScoredItem[] = items.map((item, i) => ({ ...item, score: scores[i] as number }));
    const cutoff = cutoffOf(scored.filter((s) => s.source === 'unit').map((s) => s.score));
    const per = Object.fromEntries(
      tags.map((tag) => {
        const mine = scored.filter((s) => s.language === tag);
        const plants = mine.filter((s) => s.source === 'plant');
        const units = mine.filter((s) => s.source === 'unit');
        return [tag, { plants: plants.length, plantsFlagged: plants.filter((s) => flags(s.score, cutoff)).length, units: units.length, unitsFlagged: units.filter((s) => flags(s.score, cutoff)).length }];
      }),
    );
    writeJson(out, { mode, startedAt, finishedAt: new Date().toISOString(), variant, ...VARIANTS[variant], loadSeconds: scorer.loadSeconds, scoreSeconds: seconds, segmentsPerSecond: items.length / seconds, maxRssBytes, cutoff, languages: per, items: scored });
  } else {
    const scoredFile = JSON.parse(readFileSync(need('scores'), 'utf8')) as { variant: Variant; cutoff: number; items: ScoredItem[] };
    const { cutoff, variant } = scoredFile;
    const spend: Spend = { goAhead: need('go-ahead'), maxCalls: Number(need('max-calls')), maxOutputTokens: Number(need('max-output-tokens')) };
    const { llmClient } = await import('../src/translate/client.js');
    const { models } = await import('@galanov-and-co/llm');
    const { route, RETRY_ROW } = await import('../src/translate/route.js');
    const { readLock } = await import('../src/lock/format.js');
    const client = await llmClient();
    const retry = route(RETRY_ROW, await models(RETRY_ROW), await client.loggedIn());
    if (retry === undefined) throw new Error('no provider CLI is logged in');
    process.stdout.write(`arm 3 effect: ${variant}, cutoff ${cutoff}; retry ${retry.translator.provider} ${retry.translator.model} translates, ${retry.reviewer.provider} ${retry.reviewer.model} reviews\n`);
    const product = readFileSync(path.join(root, 'i18n/brief.md'), 'utf8');
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    const spender = new Spender(path.resolve(need('ledger')), spend, client);
    const results: Record<string, unknown> = {};
    const rescores: { language: string; id: string; score: number }[] = [];
    const save = (aborted?: string): void =>
      writeJson(out, { mode, startedAt, finishedAt: new Date().toISOString(), goAhead: spend.goAhead, variant, cutoff, retry, ...(aborted === undefined ? {} : { aborted }), calls: spender.calls, rescores, languages: results });
    const scorer = await metricx(variant);
    try {
      for (const tag of tags) {
        const units = scoredFile.items.filter((s) => s.language === tag && s.source === 'unit');
        const flagged = new Map(units.filter((s) => flags(s.score, cutoff)).map((s) => [s.id, `a quality-estimation model scored it ${s.score.toFixed(2)} on a 0 (best) to 25 (worst) scale, worse than ${cutoff.toFixed(2)}`]));
        const input = { en, product, catalog: catalogOf(tag), retriedKeys: retriedOn(lock, tag, RETRY_ROW) };
        const retried = await retryFlagged(spender, tag, retry, input, flagged, 'A quality-estimation model flagged this translation');
        const again = new Map<string, string>();
        const entries = [...retried];
        const scores = await scorer.score(entries.map(([key, r]) => ({ source: (en[key] as SourceCatalog[string]).message, hypothesis: r.translation })));
        entries.forEach(([key], i) => {
          const score = scores[i] as number;
          rescores.push({ language: tag, id: key, score });
          if (flags(score, cutoff)) again.set(key, `rescored ${score.toFixed(2)}, worse than ${cutoff.toFixed(2)}`);
        });
        const course = effectUnits(units.map((u) => u.id), flagged, input.retriedKeys, retried, again);
        const still = course.filter((u) => u.stillFlagged).length;
        results[tag] = { units: course, flagged: flagged.size, retried: retried.size, stillFlagged: still, of: course.length, wilsonLower: wilsonLower(still, course.length) };
        save();
      }
      save();
    } catch (error) {
      save((error as Error).message);
      throw error;
    } finally {
      await scorer.close();
    }
  }
}
