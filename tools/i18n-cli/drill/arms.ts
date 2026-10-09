/**
 * The drill's arm 2 and its control (phase-12-drill.md "Quality checks"), and arm 2's qualification effect, limb (d).
 * They live only in the drill: nothing here ships.
 *
 * - `arms`: per language, 40 items: its 20 plants with their translations from a quality report, and 20 sentence-length
 *   sample units as decoys, each matched to a plant by English length, with the product's translations, shuffled under
 *   synthetic keys. Arm 2 back-translates the 40 into English in one call and reviews them in a second call that sees
 *   the English, the translation and the back-translation; the control reviews them in a plain review call. All three
 *   run on the default row's reviewer cell, each a fresh session. The arms record flags (a correction) only.
 * - `effect`: per language, arm 2 back-translates and reviews every sentence-length unit; each flagged unit takes the
 *   option-C retry on the retry row (translate, then review) unless the drill already retried it, and arm 2 judges the
 *   retried translations again. A unit still flagged after that counts as disputed.
 *
 * Every call goes through `translate`'s budget module under one go-ahead id and both caps, recorded in the ledger of a
 * lock file of the drill's own before it is made, as `translate` records its calls. The caps the runner passes are what
 * is left of the go-ahead's, so a go-ahead spread over several locks keeps one budget.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { getLanguage } from '@galanov-and-co/i18n/registry';

import { emptyLock, parseLock, writeLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import { messageOf } from '../src/lock/hash.js';
import { outputRatio, estimate } from '../src/translate/batch.js';
import { briefFor, briefSections, itemOf, itemView, languageSection, translatePrompt } from '../src/translate/brief.js';
import type { BriefInput } from '../src/translate/brief.js';
import { ledgerOf, reserve, settleCall } from '../src/translate/budget.js';
import type { CallRecord, Ledger, Spend } from '../src/translate/budget.js';
import type { Cell, Item, ModelClient, Reply, ReviewItem } from '../src/translate/client.js';
import type { Unit } from '../src/translate/plan.js';
import type { PoolItem } from './plant-pool.js';
import { jsonOf, parseReview, parseTranslate, REVIEW_ANSWER, REVIEW_INSTRUCTIONS, reviewPrompt } from '../src/translate/review.js';
import { unitSizes } from './sizes.js';

/** One item an arm judges: a plant or a decoy under a synthetic key, or a sample unit under its own. */
export interface ArmItem {
  readonly key: string;
  readonly source: 'plant' | 'decoy' | 'unit';
  /** The plant's pool id, or the sample unit's key. */
  readonly id: string;
  /** The English the translation is judged against: a plant's original. */
  readonly english: string;
  readonly context: string;
  readonly translation: string;
}

/** A plant as the quality report records it. */
export interface ReportedPlant {
  readonly language: string;
  readonly id: string;
  readonly translation: string | null;
}

/** mulberry32: a seeded uniform draw. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/** The sample's sentence-length units (at least 10 English words), in catalog order. */
export const sentenceKeys = (en: SourceCatalog): string[] => unitSizes(en).filter((u) => u.sentenceLength).map((u) => u.key);

/** The plants a quality report recorded for `tag`, in report order. */
export function reportedPlants(reportText: string, tag: string): ReportedPlant[] {
  return reportText
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((r) => r['type'] === 'plant' && r['language'] === tag)
    .map((r) => ({ language: tag, id: String(r['id']), translation: typeof r['translation'] === 'string' ? r['translation'] : null }));
}

/**
 * `tag`'s 40 items: each plant with a translation, and as many decoys, each the unused sentence-length unit nearest
 * the plant's original English in bytes (the first in catalog order on a tie), shuffled by `random` under the keys
 * `item.01` to `item.40`.
 */
export function armItems(input: {
  readonly en: SourceCatalog;
  readonly catalog: TranslationCatalog;
  readonly pool: readonly PoolItem[];
  readonly plants: readonly ReportedPlant[];
  readonly random: () => number;
}): ArmItem[] {
  const byId = new Map(input.pool.map((p) => [p.id, p]));
  const free = sentenceKeys(input.en).filter((key) => messageOf(input.catalog[key] ?? '').trim() !== '');
  const drawn: Omit<ArmItem, 'key'>[] = [];
  for (const plant of input.plants) {
    const item = byId.get(plant.id);
    if (item === undefined || plant.translation === null) continue;
    drawn.push({ source: 'plant', id: item.id, english: item.original, context: item.context, translation: plant.translation });
    let best = -1;
    for (let i = 0; i < free.length; i += 1) {
      const gap = (k: number): number => Math.abs(bytes((input.en[free[k] as string] as SourceCatalog[string]).message) - bytes(item.original));
      if (best < 0 || gap(i) < gap(best)) best = i;
    }
    if (best < 0) continue;
    const [key] = free.splice(best, 1) as [string];
    const unit = input.en[key] as SourceCatalog[string];
    drawn.push({ source: 'decoy', id: key, english: unit.message, context: unit.context, translation: messageOf(input.catalog[key] as TranslationCatalog[string]) });
  }
  const order = drawn.map((item) => [input.random(), item] as const).sort((a, b) => a[0] - b[0]);
  return order.map(([, item], i) => ({ key: `item.${String(i + 1).padStart(2, '0')}`, ...item }));
}

/** The back-translation prompt: each translation into English, literally, with nothing corrected. */
export function backTranslationPrompt(tag: string, items: readonly ArmItem[]): string {
  return [
    `# Instructions\n\nTranslate each text below from the language described into English. Translate what it says, literally and completely: add nothing, drop nothing and correct nothing, even where it looks wrong or odd. Keep placeholders ({name}) and tags (<link>…</link>) as they are.`,
    `# The language\n\n${languageSection(tag)}`,
    `# Texts\n\n${JSON.stringify(items.map((i) => ({ key: i.key, text: i.translation })), null, 2)}`,
    `# Answer\n\nAnswer with one JSON object and nothing else:\n{"items": [{"key": "…", "english": "…"}]}\nOne item per key above.`,
  ].join('\n\n') + '\n';
}

/** The back-translations a reply holds, by key. */
export function parseBackTranslation(text: string): Map<string, string> {
  const raw = jsonOf(text);
  const items = raw !== undefined && Array.isArray(raw['items']) ? (raw['items'] as unknown[]) : [];
  const out = new Map<string, string>();
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue;
    const { key, english } = item as Record<string, unknown>;
    if (typeof key === 'string' && typeof english === 'string') out.set(key, english);
  }
  return out;
}

export const BACK_TRANSLATION_NOTE = [
  'Each unit also has "backTranslation": another model\'s literal translation of the translation back into English.',
  'It is evidence of what the translation says. Where it differs in meaning from the English, check the translation',
  'itself; a back-translation\'s own wording is not an error.',
].join('\n');

const reviewItems = (items: readonly ArmItem[]): ReviewItem[] => items.map((i) => ({ key: i.key, english: i.english, context: i.context, translation: i.translation }));

/** Arm 2's review prompt: the review, each unit with its back-translation. */
export function arm2Prompt(input: BriefInput, items: readonly ArmItem[], back: ReadonlyMap<string, string>): string {
  const units = reviewItems(items).map((item) => ({ ...itemView(item), translation: item.translation, backTranslation: back.get(item.key) ?? '' }));
  return [...briefSections(input), `# Review\n\n${REVIEW_INSTRUCTIONS}\n${BACK_TRANSLATION_NOTE}\n\n${JSON.stringify(units, null, 2)}`, `# Answer\n\n${REVIEW_ANSWER}`].join('\n\n') + '\n';
}

/** The control's prompt: a plain review of the same items. */
export const controlPrompt = (input: BriefInput, items: readonly ArmItem[]): string => reviewPrompt(input, reviewItems(items));

/** The brief an arm's call carries: the product's, with no current translations and no sibling text to give an item away. */
export const armBrief = (tag: string, product: string): BriefInput => ({ language: tag, product, keep: [], catalog: {}, siblings: [] });

/** A call the arms make, as their report records it. */
export interface ArmCall {
  readonly kind: CallRecord['kind'];
  readonly role: string;
  readonly language: string;
  readonly row: string;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The UTF-8 bytes of the English its items carried (a back-translation's: the English each translation renders). */
  readonly englishBytes: number;
  readonly items: number;
}

/** The arms' spend: a lock file of their own, its ledger under `spend`, written before and after each call. */
export class Spender {
  readonly lock: Lock;
  readonly calls: ArmCall[] = [];

  constructor(
    readonly file: string,
    readonly spend: Spend,
    readonly client: ModelClient,
    /** Runs before each call's reservation with this lock's ledger; throws `SpendStop` to refuse it (a cap kept elsewhere). */
    readonly before?: (ledger: Ledger) => void,
  ) {
    this.lock = existsSync(file) ? parseLock(readFileSync(file, 'utf8'), file) : emptyLock();
  }

  /**
   * One call: reserved (its estimate standing in) and the lock written, then made and settled. `items` go to the client
   * with the prompt, for a fake to answer; a model reads the prompt alone. @throws SpendStop at a cap.
   */
  async call(kind: CallRecord['kind'], role: string, tag: string, cell: Cell, prompt: string, english: readonly string[], items: readonly Item[] = []): Promise<Reply> {
    const ratio = kind === 'back-translation' ? 0.55 : outputRatio(tag);
    this.before?.(ledgerOf(this.lock, this.spend));
    const record = reserve(this.lock, this.spend, {
      kind,
      language: tag,
      row: cell.row,
      provider: cell.provider,
      model: cell.model,
      outputTokens: english.reduce((n, e) => n + estimate(e, ratio), 0),
    });
    writeLock(this.file, this.lock);
    // The client sends the prompt; the request's items are for a fake to answer, and the prompt carries them here.
    const reply =
      kind === 'review'
        ? await this.client.review({ kind: 'review', language: tag, cell, prompt, items: items as readonly ReviewItem[] })
        : await this.client.translate({ kind: 'translate', language: tag, cell, prompt, items });
    settleCall(this.lock, this.spend, { record, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens });
    writeLock(this.file, this.lock);
    const { row, provider, model } = cell;
    this.calls.push({ kind, role, language: tag, row, provider, model, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, englishBytes: english.reduce((n, e) => n + bytes(e), 0), items: english.length });
    return reply;
  }
}

/** One item's outcome under arm 2 and the control. */
export interface ArmOutcome extends ArmItem {
  readonly backTranslation: string | null;
  readonly arm2: 'pass' | 'corrected' | 'unanswered';
  readonly arm2Reason?: string;
  readonly control: 'pass' | 'corrected' | 'unanswered';
  readonly controlReason?: string;
}

const outcomeOf = (answer: ReturnType<typeof parseReview>, key: string): { result: 'pass' | 'corrected' | 'unanswered'; reason?: string } => {
  const item = answer.items.find((i) => i.key === key);
  if (item === undefined) return { result: 'unanswered' };
  return item.result === 'corrected' ? { result: 'corrected', ...(item.reason === undefined ? {} : { reason: item.reason }) } : { result: 'pass' };
};

/** Arm 2 and the control on `items`: three calls on `cell`. */
export async function runArms(spender: Spender, tag: string, cell: Cell, product: string, items: readonly ArmItem[]): Promise<ArmOutcome[]> {
  const english = items.map((i) => i.english);
  const back = parseBackTranslation((await spender.call('back-translation', 'arm2-back-translation', tag, cell, backTranslationPrompt(tag, items), english)).text);
  const brief = armBrief(tag, product);
  const arm2 = parseReview((await spender.call('review', 'arm2-review', tag, cell, arm2Prompt(brief, items, back), english)).text);
  const control = parseReview((await spender.call('review', 'control-review', tag, cell, controlPrompt(brief, items), english)).text);
  return items.map((item) => {
    const a = outcomeOf(arm2, item.key);
    const c = outcomeOf(control, item.key);
    return {
      ...item,
      backTranslation: back.get(item.key) ?? null,
      arm2: a.result,
      ...(a.reason === undefined ? {} : { arm2Reason: a.reason }),
      control: c.result,
      ...(c.reason === undefined ? {} : { controlReason: c.reason }),
    };
  });
}

/** Arm 2's judgement of `items`: back-translation and review; the flagged keys with their reasons. */
async function judge(spender: Spender, tag: string, cell: Cell, product: string, items: readonly ArmItem[], role: string): Promise<{ flags: Map<string, string>; back: Map<string, string> }> {
  const english = items.map((i) => i.english);
  const back = parseBackTranslation((await spender.call('back-translation', `${role}-back-translation`, tag, cell, backTranslationPrompt(tag, items), english)).text);
  const review = parseReview((await spender.call('review', `${role}-review`, tag, cell, arm2Prompt(armBrief(tag, product), items, back), english)).text);
  const flags = new Map<string, string>();
  for (const item of review.items) if (item.result === 'corrected') flags.set(item.key, item.reason ?? '');
  return { flags, back };
}

/** One sample unit's course through arm 2's qualification effect. */
export interface EffectUnit {
  readonly key: string;
  readonly flagged: boolean;
  readonly reason?: string;
  /** The drill had retried it on the retry row: it takes no second retry. */
  readonly alreadyRetried?: true;
  readonly retried?: Retried;
  readonly stillFlagged: boolean;
  readonly finalReason?: string;
}

/** What `effect` needs of the product: its English, brief, a language's catalog and lock entries. */
export interface EffectInput {
  readonly en: SourceCatalog;
  readonly product: string;
  readonly catalog: TranslationCatalog;
  /** The units the drill retried on the retry row (their lock entry's translator row). */
  readonly retriedKeys: ReadonlySet<string>;
}

/**
 * Arm 2's qualification effect on `tag`: judge every sentence-length unit; retry each flag not already retried on the
 * retry row's cells (translate with the flag's reason as the note, then review, keeping a correction); judge the
 * retried translations again.
 */
export async function runEffect(spender: Spender, tag: string, cells: { judge: Cell; translator: Cell; reviewer: Cell }, input: EffectInput): Promise<EffectUnit[]> {
  const keys = sentenceKeys(input.en).filter((key) => messageOf(input.catalog[key] ?? '').trim() !== '');
  const unitItem = (key: string, translation: string): ArmItem => {
    const unit = input.en[key] as SourceCatalog[string];
    return { key, source: 'unit', id: key, english: unit.message, context: unit.context, translation };
  };
  const first = await judge(spender, tag, cells.judge, input.product, keys.map((k) => unitItem(k, messageOf(input.catalog[k] as TranslationCatalog[string]))), 'effect');
  const retried = await retryFlagged(spender, tag, cells, input, first.flags, 'A reviewer with a back-translation flagged this translation');
  const again = retried.size === 0 ? undefined : await judge(spender, tag, cells.judge, input.product, [...retried].map(([k, r]) => unitItem(k, r.translation)), 'effect-rejudge');
  return effectUnits(keys, first.flags, input.retriedKeys, retried, again?.flags);
}

/** A unit's option-C retry: its translation on the retry row, and the review's result. */
export interface Retried {
  readonly translation: string;
  readonly reviewed: 'pass' | 'corrected' | 'unanswered';
}

/**
 * The option-C retry of each flagged unit the drill had not retried: one translate call on the retry row's translator
 * with the flag as the note (`why: <reason>`), then one review on its reviewer, keeping a correction.
 */
export async function retryFlagged(
  spender: Spender,
  tag: string,
  cells: { translator: Cell; reviewer: Cell },
  input: EffectInput,
  flags: ReadonlyMap<string, string>,
  why: string,
): Promise<Map<string, Retried>> {
  const toRetry = sentenceKeys(input.en).filter((k) => flags.has(k) && !input.retriedKeys.has(k));
  const retried = new Map<string, Retried>();
  if (toRetry.length === 0) return retried;
  const context = { en: input.en, product: input.product, keep: [] as string[], catalog: input.catalog };
  const features = [...new Set(toRetry.map((k) => k.split('.')[0] as string))];
  const brief = briefFor(context, tag, { keys: toRetry, features });
  const items: Item[] = toRetry.map((k) => itemOf({ key: k, english: input.en[k] } as Unit, `${why}: ${flags.get(k) ?? ''}`));
  const english = items.map((i) => i.english);
  const translated = parseTranslate((await spender.call('translate', 'effect-retry-translate', tag, cells.translator, translatePrompt(brief, items), english)).text);
  const written = new Map(translated.items.map((i) => [i.key, i.message]));
  const reviewable: ReviewItem[] = items.filter((i) => written.has(i.key)).map((i) => ({ ...i, translation: written.get(i.key) as string }));
  const reviewed = reviewable.length === 0 ? undefined : parseReview((await spender.call('review', 'effect-retry-review', tag, cells.reviewer, reviewPrompt(brief, reviewable), reviewable.map((i) => i.english))).text);
  for (const item of reviewable) {
    const answer = reviewed?.items.find((a) => a.key === item.key);
    const corrected = answer?.result === 'corrected' && answer.message !== undefined;
    retried.set(item.key, { translation: corrected ? (answer.message as string) : item.translation, reviewed: answer === undefined ? 'unanswered' : answer.result });
  }
  return retried;
}

/** Each unit's course: flagged or not, retried or already retried, and still flagged after the arm judged it again. */
export function effectUnits(
  keys: readonly string[],
  flags: ReadonlyMap<string, string>,
  retriedKeys: ReadonlySet<string>,
  retried: ReadonlyMap<string, Retried>,
  again: ReadonlyMap<string, string> | undefined,
): EffectUnit[] {
  return keys.map((key) => {
    const flagged = flags.has(key);
    const base = { key, flagged, ...(flagged ? { reason: flags.get(key) as string } : {}) };
    if (!flagged) return { ...base, stillFlagged: false };
    if (retriedKeys.has(key)) return { ...base, alreadyRetried: true as const, stillFlagged: true, finalReason: flags.get(key) as string };
    const r = retried.get(key);
    if (r === undefined) return { ...base, stillFlagged: true, finalReason: 'the retry wrote no translation' };
    const still = again?.has(key) === true;
    return { ...base, retried: r, stillFlagged: still, ...(still ? { finalReason: again?.get(key) as string } : {}) };
  });
}

/** The 95% Wilson score interval's lower bound of `k` of `n`. */
export function wilsonLower(k: number, n: number, z = 1.959963984540054): number {
  if (n === 0) return 0;
  const p = k / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return (centre - margin) / (1 + (z * z) / n);
}

/** The keys of `tag` the drill retried on `row`: its lock entries whose translator ran there. */
export function retriedOn(lock: Lock, tag: string, row: string): Set<string> {
  return new Set(Object.entries(lock.entries[tag] ?? {}).filter(([, e]) => e.translator?.row === row).map(([k]) => k));
}

export const isTier23 = (tag: string): boolean => (getLanguage(tag)?.tier ?? 0) >= 2;

export const writeJson = (file: string, value: unknown): void => writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);

/** What a run of the arms or the effect writes to `--out`, read back to resume. */
export interface ArmsRecord {
  readonly mode: 'arms' | 'effect';
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly goAhead: string;
  /** The judge's cell, and the retry row's translator and reviewer. */
  readonly cells: { readonly judge: Cell; readonly translator: Cell; readonly reviewer: Cell };
  readonly aborted?: string;
  readonly calls: readonly ArmCall[];
  readonly languages: Readonly<Record<string, unknown>>;
  /** Earlier runs' start times, oldest first, when this one resumed them. */
  readonly resumed?: readonly string[];
}

/** What a run needs besides the spender: the product, the languages in order, and the mode's own inputs. */
export interface ArmsRunInput {
  readonly mode: 'arms' | 'effect';
  readonly tags: readonly string[];
  readonly en: SourceCatalog;
  readonly product: string;
  readonly catalogOf: (tag: string) => TranslationCatalog;
  readonly cells: { judge: Cell; translator: Cell; reviewer: Cell };
  /** `arms`: the default row's quality report, the plant pool and the seed. */
  readonly report?: string;
  readonly pool?: readonly PoolItem[];
  readonly seed?: number;
  /** `effect`: the product's lock, for the units the drill retried on `retryRow`. */
  readonly lock?: Lock;
  readonly retryRow?: string;
  /** The record file: written after each language; a language it already holds is skipped, so a re-run resumes. */
  readonly out: string;
  readonly now?: () => string;
}

/**
 * Runs the arms or the effect language by language, writing the record after each. A language the record already
 * holds is skipped with no call; `arms` still draws its items, so the seeded shuffle of every later language is the
 * one an unbroken run draws. An abort (a cap, a failed call) is written to the record before it is rethrown.
 */
export async function runLanguages(spender: Spender, input: ArmsRunInput): Promise<ArmsRecord> {
  const now = input.now ?? ((): string => new Date().toISOString());
  const prior = existsSync(input.out) ? (JSON.parse(readFileSync(input.out, 'utf8')) as ArmsRecord) : undefined;
  if (prior !== undefined && prior.mode !== input.mode) throw new Error(`${input.out} holds a ${prior.mode} record, not ${input.mode}`);
  if (prior !== undefined && prior.goAhead !== spender.spend.goAhead) throw new Error(`${input.out} was written under ${prior.goAhead}, not ${spender.spend.goAhead}`);
  const startedAt = now();
  const results: Record<string, unknown> = { ...(prior?.languages ?? {}) };
  const resumed = prior === undefined ? undefined : [...(prior.resumed ?? []), prior.startedAt];
  const record = (aborted?: string): ArmsRecord => ({
    mode: input.mode,
    startedAt,
    finishedAt: now(),
    goAhead: spender.spend.goAhead,
    cells: input.cells,
    ...(resumed === undefined ? {} : { resumed }),
    ...(aborted === undefined ? {} : { aborted }),
    calls: [...(prior?.calls ?? []), ...spender.calls],
    languages: results,
  });
  const save = (aborted?: string): ArmsRecord => {
    const r = record(aborted);
    writeJson(input.out, r);
    return r;
  };
  try {
    const random = input.mode === 'arms' ? seeded(input.seed as number) : undefined;
    for (const tag of input.tags) {
      if (input.mode === 'arms') {
        const items = armItems({ en: input.en, catalog: input.catalogOf(tag), pool: input.pool as PoolItem[], plants: reportedPlants(input.report as string, tag), random: random as () => number });
        if (tag in results) continue;
        results[tag] = await runArms(spender, tag, input.cells.judge, input.product, items);
      } else {
        if (tag in results) continue;
        const units = await runEffect(spender, tag, input.cells, { en: input.en, product: input.product, catalog: input.catalogOf(tag), retriedKeys: retriedOn(input.lock as Lock, tag, input.retryRow as string) });
        const still = units.filter((u) => u.stillFlagged).length;
        results[tag] = { units, flagged: units.filter((u) => u.flagged).length, retried: units.filter((u) => u.retried !== undefined).length, stillFlagged: still, of: units.length, wilsonLower: wilsonLower(still, units.length) };
      }
      save();
    }
    return save();
  } catch (error) {
    save((error as Error).message);
    throw error;
  }
}

/**
 * `pnpm exec tsx drill/arms.ts <arms|effect> --root <product> --ledger <lock file> --go-ahead <id> --max-calls <n>
 * --max-output-tokens <n> --languages <tag,…> --out <json> [--report <quality report>] [--seed <n>]`: the caps are
 * what is left of the go-ahead's after the other locks' ledgers (this ledger's own calls count against them too).
 * `arms` needs the default row's quality report and the seed; `effect` reads the product's lock for the units the
 * drill retried. Re-run with the same `--out` to resume: a language it holds makes no call.
 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const { parseArgs } = await import('node:util');
  const path = await import('node:path');
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      ledger: { type: 'string' },
      'go-ahead': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-output-tokens': { type: 'string' },
      languages: { type: 'string' },
      out: { type: 'string' },
      report: { type: 'string' },
      seed: { type: 'string' },
    },
  });
  const mode = positionals[0];
  const need = (name: keyof typeof values): string => {
    const value = values[name];
    if (typeof value !== 'string' || value === '') throw new Error(`--${name} is required`);
    return value;
  };
  if (mode !== 'arms' && mode !== 'effect') throw new Error('usage: tsx drill/arms.ts <arms|effect> …');
  const root = path.resolve(need('root'));
  const spend: Spend = { goAhead: need('go-ahead'), maxCalls: Number(need('max-calls')), maxOutputTokens: Number(need('max-output-tokens')) };
  const tags = need('languages').split(',').filter((t) => t !== '');
  const { agentClient } = await import('../src/translate/client.js');
  const { models } = await import('@galanov-and-co/llm');
  const { route, DEFAULT_ROW, RETRY_ROW } = await import('../src/translate/route.js');
  const { readLock } = await import('../src/lock/format.js');
  const { loadPool } = await import('./plant-pool.js');
  const { PLANTS } = await import('./sizes.js');
  const client = await agentClient();
  const loggedIn = await client.loggedIn();
  const cells = route(DEFAULT_ROW, await models(DEFAULT_ROW), loggedIn);
  const retry = route(RETRY_ROW, await models(RETRY_ROW), loggedIn);
  if (cells === undefined || retry === undefined) throw new Error('no provider CLI is logged in');
  process.stdout.write(`arms judge on ${cells.reviewer.row}: ${cells.reviewer.provider} ${cells.reviewer.model}; retry ${retry.translator.provider} ${retry.translator.model} translates, ${retry.reviewer.provider} ${retry.reviewer.model} reviews\n`);
  const en = JSON.parse(readFileSync(path.join(root, 'i18n/en.json'), 'utf8')) as SourceCatalog;
  const product = readFileSync(path.join(root, 'i18n/brief.md'), 'utf8');
  const catalogOf = (tag: string): TranslationCatalog => JSON.parse(readFileSync(path.join(root, `i18n/${tag}.json`), 'utf8')) as TranslationCatalog;
  const spender = new Spender(path.resolve(need('ledger')), spend, client);
  await runLanguages(spender, {
    mode,
    tags,
    en,
    product,
    catalogOf,
    cells: { judge: cells.reviewer, translator: retry.translator, reviewer: retry.reviewer },
    out: path.resolve(need('out')),
    ...(mode === 'arms' ? { report: readFileSync(need('report'), 'utf8'), pool: loadPool(PLANTS), seed: Number(need('seed')) } : { lock: readLock(path.join(root, 'i18n/translate.lock')), retryRow: RETRY_ROW }),
  });
}
