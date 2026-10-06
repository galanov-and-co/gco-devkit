/**
 * The bars' input from the drill's records (phase-12-drill.md Design "Quality checks", "Bar runs"): the quality
 * reports and locks of the full drill's products, the arms' records and arm 3's scores, read into the `BarInput`
 * `bars.ts` judges. Nothing here calls a model.
 *
 * Choices the records leave open, fixed here:
 * - A resumed run appends to its quality report, so a language's item record read twice keeps the last, and a plant
 *   record read twice (by pool id: a resumed batch draws new synthetic keys) keeps the last.
 * - A plant is judged when its first-pass batch was reviewed and was not a `cannot` batch (Design "Quality checks",
 *   plants limb (a); the orchestrator's ruling, PD-132): not when the translator dropped it (no translation), nor when
 *   no review call record follows its batch's translate call (a failed call). The report records no batch's verdict,
 *   so a batch counts as `cannot` when the lock shows every one of its real keys retried onto the retry row: the
 *   `cannot` branch retries the whole batch, and a partial retry is the disputed or mislabelled keys alone. A whole
 *   retry is `cannot` or every key failed review; `cannotBatches` names which the records prove, and either way the
 *   batch counts unjudged (PD-132).
 * - A unit's index is its position in the sample's catalog order (`en.json`), so odd and even halves are fixed by
 *   the sample, not by which units a language's review answered.
 * - The language-ID rate is the passage-level one (orchestrator ruling under PD-125 item 1) when `lidRates` gives it,
 *   else the lock's key-level `lid.failed / keys`. Whether the existing signals pass a language is `passes`' answer
 *   when given (step 8's threshold, `report.ts`), else the lock's key-level threshold.
 * - Plants' cost (d): each plant's tokens are its translation's characters times its language's translate calls'
 *   tokens per character (the calls that carried plants); at 3 plants per language against step 10's key count, the
 *   template catalog's English bytes times the language's translate output per English byte, pooled over L23.
 * - Arm 2's cost (c) is per English byte, both sides (`bars.ts` Costs).
 * - Arm 3's cutoff is the 90th percentile of the real units' scores pooled over every score file given; its decoys
 *   are arm 2's (sample units matched to the plants by length), flagged by their own unit scores.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { SourceCatalog } from '@galanov-and-co/i18n/build';
import { TRANSLITERATED } from '@galanov-and-co/i18n/build';
import { LANGUAGES } from '@galanov-and-co/i18n/registry';

import { overThreshold } from '../src/check/qualify.js';
import { readLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import { RETRY_ROW } from '../src/translate/route.js';
import { WEIGHTS, wordsOf } from './spans.js';
import type { ErrorSpan } from './spans.js';
import type { PoolItem } from './plant-pool.js';
import type { ArmOutcome } from './arms.js';
import { cutoffOf, flags } from './arm3.js';
import type { ScoredItem } from './arm3.js';
import type { ArmItemResult, BarInput, Costs, EffectResult, LanguageData, PlantResult, UnitScore } from './bars.js';
import { isSentenceLength } from './sizes.js';

/** A quality-report record, as one JSON line. */
type Row = Record<string, unknown>;

export const rows = (text: string): Row[] =>
  text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as Row);

/** The last record per (language, key) of `type`. */
function lastBy(records: readonly Row[], type: string): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const r of records) if (r['type'] === type) out.set(`${String(r['language'])}\u0000${String(r['key'])}`, r);
  return out;
}

/** One drill product: its English, lock and quality report. */
export interface Product {
  readonly en: SourceCatalog;
  readonly lock: Lock;
  readonly report: readonly Row[];
}

export function readProduct(root: string, report = path.join(root, 'quality-report.jsonl')): Product {
  return {
    en: JSON.parse(readFileSync(path.join(root, 'i18n/en.json'), 'utf8')) as SourceCatalog,
    lock: readLock(path.join(root, 'i18n/translate.lock')),
    report: rows(readFileSync(report, 'utf8')),
  };
}

const points = (spans: readonly ErrorSpan[]): number => spans.reduce((n, s) => n + WEIGHTS[s.severity], 0);
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** The drill's languages a model translates, in `languages.yaml` order, each with the product holding it. */
export function drillLanguages(products: readonly Product[]): { tag: string; tier: number; product: Product }[] {
  const derived = new Set(Object.keys(TRANSLITERATED));
  return LANGUAGES.flatMap((l) => {
    if (l.code === 'en' || derived.has(l.code)) return [];
    const product = products.find((p) => p.lock.languages[l.code] !== undefined);
    return product === undefined ? [] : [{ tag: l.code, tier: l.tier, product }];
  });
}

export interface EvidenceInput {
  readonly products: readonly Product[];
  readonly pool: readonly PoolItem[];
  /** Passage-level language-ID failure rates by language (Tiers 2–3 with `lid: on`). */
  readonly lidRates?: Readonly<Record<string, number>>;
  /** Whether the existing signals pass each language, as step 8 judges them (`report.ts`). */
  readonly passes?: Readonly<Record<string, boolean>>;
  /** Step 10's English: the template catalog. */
  readonly template: SourceCatalog;
  readonly arms?: { readonly sample: readonly string[]; readonly records: readonly { readonly languages: Readonly<Record<string, unknown>>; readonly calls: readonly Row[] }[] };
  readonly arm3?: { readonly scores: readonly { readonly items: readonly ScoredItem[]; readonly loadSeconds: number; readonly segmentsPerSecond: number }[]; readonly ranAsRequired: boolean };
  readonly effect?: BarInput['effect'];
}

/** `tag`'s plant records, the last of each pool id. */
function plantRecords(report: readonly Row[], tag: string): Row[] {
  const out = new Map<string, Row>();
  for (const r of report) if (r['type'] === 'plant' && r['language'] === tag) out.set(String(r['id']), r);
  return [...out.values()];
}

/** One reviewed batch in a quality report: its review call record and the real keys of its item records. */
interface Batch {
  readonly call: Row;
  readonly keys: string[];
}

/** `tag`'s reviewed batches in report order, and the batch each plant record follows (none for a dropped plant). */
function batchesOf(report: readonly Row[], tag: string): { batches: Batch[]; batchOf: Map<Row, Batch> } {
  const batches: Batch[] = [];
  const batchOf = new Map<Row, Batch>();
  let batch: Batch | undefined;
  for (const r of report) {
    if (r['language'] !== tag) continue;
    if (r['type'] === 'call') {
      batch = r['kind'] === 'review' ? { call: r, keys: [] } : undefined;
      if (batch !== undefined) batches.push(batch);
    } else if (r['type'] === 'item' && batch !== undefined) batch.keys.push(String(r['key']));
    else if (r['type'] === 'plant' && batch !== undefined) batchOf.set(r, batch);
  }
  return { batches, batchOf };
}

/** Whether every one of `keys` is on the retry row in `tag`'s lock entries: the whole batch was retried. */
const wholeRetried = (lock: Pick<Lock, 'entries'>, tag: string, keys: readonly string[]): boolean =>
  keys.length > 0 && keys.every((k) => lock.entries[tag]?.[k]?.translator?.row === RETRY_ROW);

/**
 * `tag`'s planted `cannot` batches (batches carrying plants, every real key retried whole onto the retry row), each
 * `proven` when the records rule out every key having failed review instead:
 * - the lock's verdict is the last batch's, and `native` on the retry row comes only from the `cannot` branch (outside
 *   it the verdict is `lower(first pass, retry)`, which keeps the first pass's on a tie); or
 * - the ledger shows the batch's first pass made one translate and one review call: a key fails review only after a
 *   second review round, or is mislabelled only after a language-ID retranslation, so no key could fail. The first
 *   pass is the batch's calls before its retry-row translate, read by kind and order alone: a review's row is its
 *   partner's under PD-129, so it does not tell a first-pass review from the retry's. A batch with no retry-row
 *   translate in the ledger proves nothing. The ledger's batches are matched to the report's in order by their planted
 *   calls, and only when their counts agree.
 * The ledger keeps one group per go-ahead, and joining groups in insertion order need not give call order, so a
 * language with calls in more than one group gets no ledger proof (it still counts, unproven) rather than an error that
 * would stop the bar run.
 */
export function cannotBatches(report: readonly Row[], tag: string, lock: Pick<Lock, 'entries' | 'languages' | 'ledger'>): { keys: string[]; proven: boolean }[] {
  const { batches } = batchesOf(report, tag);
  const planted = batches.filter((b) => num(b.call['plants']) > 0);
  const groups = Object.values(lock.ledger)
    .map((l) => (Array.isArray(l['log']) ? (l['log'] as Row[]) : []).filter((c) => c['language'] === tag))
    .filter((g) => g.length > 0);
  const log = groups.length === 1 ? (groups[0] as Row[]) : [];
  const segments: Row[][] = [];
  for (const c of log) {
    if (c['kind'] === 'translate' && c['row'] !== RETRY_ROW && num(c['plants']) > 0) segments.push([]);
    segments.at(-1)?.push(c);
  }
  const verdict = lock.languages[tag]?.verdict;
  const oneRound = (segment: readonly Row[] | undefined): boolean => {
    if (segment === undefined) return false;
    const retry = segment.findIndex((c) => c['kind'] === 'translate' && c['row'] === RETRY_ROW);
    if (retry === -1) return false;
    const first = segment.slice(0, retry);
    return first.length === 2 && first[0]?.['kind'] === 'translate' && first[1]?.['kind'] === 'review';
  };
  return batches
    .filter((b) => planted.includes(b) && wholeRetried(lock, tag, b.keys))
    .map((b) => ({
      keys: b.keys,
      proven:
        (b === batches.at(-1) && verdict?.value === 'native' && verdict.row === RETRY_ROW) ||
        (segments.length === planted.length && oneRound(segments[planted.indexOf(b)])),
    }));
}

/**
 * `tag`'s plants in pool order, the last record of each pool id. A plant's record follows its batch's first review
 * call record (`run.ts` writes them after that call), and the item records after it name the batch's real keys; a
 * translate call ends the batch before it, so a plant the translator dropped, written before its batch's review,
 * follows none. A plant is judged when it has a translation, follows a review and its batch is not `cannot` by `lock`
 * (the header's rule).
 */
export function plantsOf(report: readonly Row[], tag: string, pool: readonly Pick<PoolItem, 'id'>[], lock: Pick<Lock, 'entries'>): PlantResult[] {
  const position = new Map(pool.map((p, i) => [p.id, i + 1]));
  const { batchOf } = batchesOf(report, tag);
  return plantRecords(report, tag)
    .map((r) => {
      const batch = batchOf.get(r);
      return {
        position: position.get(String(r['id'])) ?? 0,
        id: String(r['id']),
        judged: typeof r['translation'] === 'string' && batch !== undefined && !wholeRetried(lock, tag, batch.keys),
        caught: r['caught'] === true,
        caughtByCorrection: r['caughtByCorrection'] === true,
      };
    })
    .sort((a, b) => a.position - b.position);
}

/** A language's units, plants and signals. */
function languageData(tag: string, tier: number, product: Product, input: EvidenceInput): LanguageData {
  const { pool, lidRates, passes } = input;
  const order = new Map(Object.keys(product.en).map((k, i) => [k, i + 1]));
  const units: UnitScore[] = [...lastBy(product.report, 'item').values()]
    .filter((r) => r['language'] === tag && order.has(String(r['key'])) && Array.isArray(r['spans']))
    .map((r) => ({ index: order.get(String(r['key'])) as number, words: num(r['words']), points: points(r['spans'] as ErrorSpan[]) }))
    .sort((a, b) => a.index - b.index);
  const plants = plantsOf(product.report, tag, pool, product.lock);
  const record = product.lock.languages[tag] ?? { keys: 0, failing: 0 };
  const keys = record.keys;
  const lid = lidRates?.[tag] ?? (record.lid === undefined || keys === 0 ? null : record.lid.failed / keys);
  return {
    tag,
    tier,
    units,
    disputeRate: keys === 0 ? 0 : (record.disputed?.count ?? 0) / keys,
    lidRate: tier >= 2 ? lid : null,
    passesSignals: passes?.[tag] ?? overThreshold(record) === undefined,
    plants,
  };
}

const calls = (product: Product, tag: string, kind: string): Row[] => product.report.filter((r) => r['type'] === 'call' && r['language'] === tag && r['kind'] === kind);
const sum = (rs: readonly Row[], field: string): number => rs.reduce((n, r) => n + num(r[field]), 0);

/** Each check's cost inputs. */
export function costs(input: EvidenceInput): Costs {
  const langs = drillLanguages(input.products);
  let spanTokens = 0;
  let firstReviewTokens = 0;
  for (const l of langs.filter((x) => x.tier >= 1)) {
    for (const r of calls(l.product, l.tag, 'review')) {
      firstReviewTokens += num(r['outputTokens']);
      const chars = num(r['responseCharacters']);
      spanTokens += chars === 0 ? 0 : (num(r['outputTokens']) * num(r['spanCharacters'])) / chars;
    }
  }
  const templateBytes = Object.values(input.template).reduce((n, e) => n + Buffer.byteLength(e.message, 'utf8'), 0);
  let plantTokens = 0;
  let translateTokens = 0;
  let trByte = { out: 0, bytes: 0 };
  for (const l of langs.filter((x) => x.tier >= 2)) {
    const translate = calls(l.product, l.tag, 'translate');
    const withPlants = translate.filter((r) => num(r['plants']) > 0);
    const perChar = sum(withPlants, 'responseCharacters') === 0 ? 0 : sum(withPlants, 'outputTokens') / sum(withPlants, 'responseCharacters');
    const plants = plantRecords(l.product.report, l.tag).filter((r) => typeof r['translation'] === 'string');
    const mean = plants.length === 0 ? 0 : plants.reduce((n, r) => n + num(r['characters']) * perChar, 0) / plants.length;
    const ratio = sum(translate, 'englishBytes') === 0 ? 0 : sum(translate, 'outputTokens') / sum(translate, 'englishBytes');
    plantTokens += 3 * mean;
    translateTokens += templateBytes * ratio;
    const review = calls(l.product, l.tag, 'review');
    trByte = { out: trByte.out + sum(translate, 'outputTokens') + sum(review, 'outputTokens'), bytes: trByte.bytes + sum(translate, 'englishBytes') };
  }
  const armCalls = (input.arms?.records ?? []).flatMap((r) => r.calls);
  const role = (name: string): Row[] => armCalls.filter((c) => c['role'] === name);
  const back = role('arm2-back-translation');
  const added = sum(back, 'outputTokens') + sum(role('arm2-review'), 'outputTokens') - sum(role('control-review'), 'outputTokens');
  const scores = input.arm3?.scores ?? [];
  const sentenceKeys = Object.values(input.template).filter((e) => isSentenceLength(wordsOf(e.message))).length;
  const l23 = langs.filter((x) => x.tier >= 2).length;
  const rate = scores.length === 0 ? 0 : Math.min(...scores.map((s) => s.segmentsPerSecond));
  const load = scores.length === 0 ? 0 : Math.max(...scores.map((s) => s.loadSeconds));
  return {
    errorReports: { spanTokens, firstReviewTokens },
    plants: { plantTokens, translateTokens },
    arm2: { addedPerByte: sum(back, 'englishBytes') === 0 ? 0 : added / sum(back, 'englishBytes'), translateReviewPerByte: trByte.bytes === 0 ? 0 : trByte.out / trByte.bytes },
    arm3: { ranAsRequired: input.arm3?.ranAsRequired === true, templateWallMinutes: rate === 0 ? Infinity : (load + (sentenceKeys * l23) / rate) / 60 },
  };
}

/** The arms' outcomes per sampled language: arm 2's and the control's flags, and arm 3's from its scores. */
export function armItemsOf(input: EvidenceInput): Record<string, ArmItemResult[]> {
  const scores = input.arm3?.scores.flatMap((s) => s.items) ?? [];
  const cutoff = scores.some((s) => s.source === 'unit') ? cutoffOf(scores.filter((s) => s.source === 'unit').map((s) => s.score)) : undefined;
  const scoreOf = new Map(scores.map((s) => [`${s.language}\u0000${s.source}\u0000${s.id}`, s.score]));
  const out: Record<string, ArmItemResult[]> = {};
  for (const record of input.arms?.records ?? []) {
    for (const [tag, outcomes] of Object.entries(record.languages)) {
      out[tag] = (outcomes as ArmOutcome[])
        .filter((o) => o.source === 'plant' || o.source === 'decoy')
        .map((o) => {
          const score = scoreOf.get(`${tag}\u0000${o.source === 'plant' ? 'plant' : 'unit'}\u0000${o.id}`);
          return { source: o.source as 'plant' | 'decoy', id: o.id, arm2: o.arm2 === 'corrected', control: o.control === 'corrected', ...(score === undefined || cutoff === undefined ? {} : { arm3: flags(score, cutoff) }) };
        });
    }
  }
  return out;
}

/**
 * An arm's qualification effect over L23 from its effect records: a still-flagged unit counts as disputed, and as a
 * failing key unless the drill had already disputed it; a language under the threshold before and over it after is
 * newly failed.
 */
export function effectOf(products: readonly Product[], records: readonly { readonly languages: Readonly<Record<string, unknown>> }[]): EffectResult {
  const newlyFailed: string[] = [];
  const stillFlagged: Record<string, { still: number; of: number }> = {};
  const byTag = new Map(drillLanguages(products).map((l) => [l.tag, l]));
  for (const record of records) {
    for (const [tag, raw] of Object.entries(record.languages)) {
      const r = raw as { units: readonly { key: string; stillFlagged: boolean }[]; stillFlagged: number; of: number };
      stillFlagged[tag] = { still: r.stillFlagged, of: r.of };
      const l = byTag.get(tag);
      if (l === undefined) continue;
      const lock = l.product.lock.languages[tag] ?? { keys: 0, failing: 0 };
      if (overThreshold(lock) !== undefined) continue;
      const entries = l.product.lock.entries[tag] ?? {};
      const added = r.units.filter((u) => u.stillFlagged && entries[u.key]?.review?.result !== 'disputed').length;
      const disputed = { ...(lock.disputed ?? { row: 'arm', provider: 'arm', model: 'arm' }), count: (lock.disputed?.count ?? 0) + added };
      if (overThreshold({ ...lock, failing: lock.failing + added, disputed }) !== undefined) newlyFailed.push(tag);
    }
  }
  return { newlyFailed, stillFlagged };
}

export function barInput(input: EvidenceInput): BarInput {
  return {
    languages: drillLanguages(input.products).map((l) => languageData(l.tag, l.tier, l.product, input)),
    arms: { sample: input.arms?.sample ?? [], items: armItemsOf(input) },
    costs: costs(input),
    ...(input.effect === undefined ? {} : { effect: input.effect }),
  };
}
