/**
 * `translate`'s core (design §4.4): plan, call, validate, write. Per language, per batch: one translate call, then
 * one review call on the reviewer's cell; a correction is validated and reviewed once more, and a key still failing
 * after those two rounds is written with the reviewer's best valid version, disputed with its reason. On Tiers 2–3
 * language-ID follows (lid/). Under D14 option C, a key still disputed or mislabelled, or the whole batch after a
 * `cannot` verdict, is then translated and reviewed once on the retry row (route.ts), and the signals are computed
 * after it. Nothing that fails a validator is written. Each batch is written with its lock entries before the next
 * call, and each call is recorded in the go-ahead's ledger before it is made (budget.ts).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

import { compileTranslation } from '@galanov-and-co/i18n/build';
import type { CompiledSource, SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { textOf } from '../check/validate.js';

import { serializeLock } from '../lock/format.js';
import type { Entry, Lock } from '../lock/format.js';
import { sourceHash, valueHash } from '../lock/hash.js';
import { takeHold } from '../lock/hold.js';
import { preflight } from '../preflight/index.js';
import type { Problem } from '../problem.js';
import { LOCK_FILE, readProduct } from '../product.js';
import type { Product } from '../product.js';
import { batches, estimate, outputRatio, OUTPUT_BUDGET } from './batch.js';
import type { Batch } from './batch.js';
import { briefFor, itemOf, translatePrompt } from './brief.js';
import type { BriefContext } from './brief.js';
import { ledgerOf, reserve, settleCall, SpendStop } from './budget.js';
import type { Spend } from './budget.js';
import type { Cell, Item, ModelClient, Reply, Request, ReviewItem, Verdict } from './client.js';
import { correctiveNote, labelled, mislabelled, passages } from './lid/index.js';
import type { LanguageId } from './lid/index.js';
import { languagePlan, plan } from './plan.js';
import type { LanguagePlan, Mode, Unit } from './plan.js';
import { languageRecord, lower, overThreshold, recordedVerdict } from './qualify.js';
import type { Judged } from './qualify.js';
// quality-check: error-reports
import { errorScore, parseSpans, recordSpans, SPAN_ANSWER, wantsSpans } from './quality/error-report.js';
// quality-check: error-reports
import type { ParsedSpans, Score } from './quality/error-report.js';
// quality-check: plants
import { insertPlants, missOmitted, plantCount, plantCounts, plantRun, reviewEnglish, splitPlants } from './quality/plants.js';
// quality-check: plants
import type { PlantOptions, PlantOutcome, PlantRun } from './quality/plants.js';
// quality-check: both
import { callRecord } from './quality/report.js';
// quality-check: both
import type { QualityReport } from './quality/report.js';
import { parseReview, parseTranslate, reviewPrompt } from './review.js';
import type { Cells } from './route.js';
import { transform } from './transform.js';
import { validate } from './validate.js';
import { dropOrphans, settle, unsettled } from './settle.js';
import { ordered, recover, writeLanguage, writeLockFile } from './write.js';

export interface RunOptions {
  readonly client: ModelClient;
  /** The translator's and the reviewer's cells on the default row (route.ts). */
  readonly cells: Cells;
  /** The option-C retry row's cells; absent, there is no retry (`--category`, or options A and B). */
  readonly retry?: Cells;
  /** The go-ahead's caps; absent, no ledger is kept (tests). */
  readonly spend?: Spend;
  readonly only?: readonly string[];
  /** Output tokens per call (decisions.md PD-17). */
  readonly budget?: number;
  /** The language identifier for Tiers 2–3; a run that would label a language refuses without one. */
  readonly lid?: LanguageId;
  /**
   * Review rounds per batch on the default row: 2 (the option-C retry keeps 1). A test sets 0 to write translations
   * no review round reached.
   */
  readonly rounds?: number;
  // quality-check: both
  /** The experimental quality checks (quality/); absent, neither runs and a run's prompts and lockfile are unchanged. */
  readonly quality?: QualityOptions;
}

// quality-check: both
/** `--experimental-quality-checks` (phase-9-translate.md Design "Quality checks"). */
export interface QualityOptions {
  // quality-check: error-reports
  readonly errorReports?: boolean;
  // quality-check: plants
  readonly plants?: PlantOptions;
  readonly report?: QualityReport;
}

/** A key written disputed, or not written at all because no version passed the validators. */
export interface Outcome {
  readonly key: string;
  readonly reason: string;
}

export interface LanguageResult {
  readonly translated: number;
  readonly disputed: readonly Outcome[];
  readonly failed: readonly Outcome[];
  /** `manual` values the validators find problems in; kept, since they are a person's. */
  readonly manual: readonly Outcome[];
  /** Keys whose passage language-ID still mislabels after the corrective retry, with the label it read. */
  readonly lid: readonly Outcome[];
  /** The latest batch's verdict, the lower of translator's and reviewer's (decisions.md PD-15). */
  readonly verdict?: Verdict;
  /** Why the language is over the qualification threshold after this run (`overThreshold`); absent when it is not. */
  readonly over?: string;
  /** Keys translated again on the retry row (option C). */
  readonly retried: readonly string[];
  /** Reviewed on the translator's provider: only one provider was logged in (PD-18). */
  readonly singleProvider?: true;
  /** The translator's `doubt` notes, the English it found ambiguous, by key; absent when it raised none. */
  readonly doubts?: readonly Outcome[];
  // quality-check: error-reports
  /** This run's malformed spans and span lists, dropped, and the language's score over its counting cells. */
  readonly errorReports?: { readonly malformed: number; readonly score?: Score & { readonly cells: readonly (Score & { readonly row: string; readonly provider: string; readonly model: string })[] } };
  // quality-check: plants
  /** This run's plant outcomes, and the language's over its counting cells. */
  readonly plants?: { readonly run?: PlantOutcome; readonly total?: PlantOutcome };
}

export interface RunResult {
  /** The preflight's problems; when any, nothing was changed. */
  readonly problems: readonly Problem[];
  readonly calls: number;
  readonly outputTokens: number;
  readonly written: readonly string[];
  /** What a killed run left that this run finished or removed first (`recover`). */
  readonly recovered: readonly string[];
  readonly languages: Readonly<Record<string, LanguageResult>>;
  /** Why the run stopped before a call: the go-ahead's caps were reached (budget.ts). */
  readonly aborted?: string;
}

const ORDER: Readonly<Record<Mode, number>> = { model: 0, transliterated: 1, pseudo: 2 };


/** A unit's state through the review rounds. */
interface State {
  readonly unit: Unit;
  /** The first translation, as the translator returned it. */
  first: string;
  /** The text under review. */
  current: string;
  /** The last version that passed the validators. */
  valid?: string;
  problems: string[];
  result?: 'pass' | 'corrected' | 'disputed';
  reason?: string;
  /** The label language-ID still read after the corrective retry. */
  lid?: string;
  /** The cells that translated and reviewed this version. */
  readonly cells: Cells;
}

/** What one run holds while it works. */
interface Session {
  readonly root: string;
  readonly product: Product;
  readonly en: SourceCatalog;
  readonly source: CompiledSource;
  readonly keep: readonly string[];
  readonly lock: Lock;
  /** The lock as this run last read or wrote it (lock/shared.ts), so each write folds in what a concurrent sync wrote. */
  base: string | undefined;
  readonly options: RunOptions;
  /** Every catalog as this run last wrote it: a transliterated language reads its source's here. */
  readonly catalogs: Map<string, TranslationCatalog | string>;
  calls: number;
  outputTokens: number;
  readonly written: Set<string>;
  /** Per language, the translator's latest `doubt` note by key. */
  readonly doubts: Map<string, Map<string, string>>;
  // quality-check: both
  readonly quality?: Quality;
}

// quality-check: both
/** A run's quality-check state. */
interface Quality {
  readonly report?: QualityReport;
  // quality-check: error-reports
  /** Per language, the malformed spans and span lists this run dropped. */
  readonly malformed?: Map<string, number>;
  // quality-check: plants
  readonly plants?: PlantRun;
}

// quality-check: both
function qualityOf(options: QualityOptions): Quality {
  return {
    ...(options.report === undefined ? {} : { report: options.report }),
    // quality-check: error-reports
    ...(options.errorReports === true ? { malformed: new Map<string, number>() } : {}),
    // quality-check: plants
    ...(options.plants === undefined ? {} : { plants: plantRun(options.plants) }),
  };
}

// quality-check: both
/** A first-pass call's record in the quality report, with each check's fields. */
function reportCall(session: Session, made: Made): void {
  const report = session.quality?.report;
  if (report === undefined) return;
  // quality-check: plants
  const plants = session.quality?.plants;
  const extra = {
    // quality-check: plants
    ...(plants === undefined ? {} : { plants: plantCount(plants, made.request.items) }),
    // quality-check: error-reports
    ...(made.spans === undefined ? {} : { spanCharacters: made.spans.characters }),
  };
  report.write(callRecord(made.request, made.reply, extra));
}

// quality-check: both
/** A call as the quality report records it. */
interface Made {
  readonly request: Request;
  readonly reply: Reply;
  // quality-check: error-reports
  readonly spans?: ParsedSpans;
}

/** Writes the lock alone: the ledger before and after a call, and an abort. */
function writeLock(session: Session): void {
  if (writeLockFile(session.root, session)) session.written.add(LOCK_FILE);
}

/** One model call: recorded in the ledger (and the lock written) before it is made, settled after. */
async function call(session: Session, request: Request, run: () => Promise<Reply>): Promise<Reply> {
  const { spend } = session.options;
  const ratio = outputRatio(request.language);
  const record =
    spend === undefined
      ? undefined
      : reserve(session.lock, spend, {
          kind: request.kind,
          language: request.language,
          row: request.cell.row,
          provider: request.cell.provider,
          model: request.cell.model,
          outputTokens: request.items.reduce((n, item) => n + estimate(item.english, ratio), 0),
          // quality-check: plants
          ...(session.quality?.plants === undefined ? {} : { plants: plantCount(session.quality.plants, request.items) }),
        });
  if (record !== undefined) writeLock(session);
  session.calls += 1;
  const reply = await run();
  session.outputTokens += reply.outputTokens;
  if (spend !== undefined && record !== undefined) {
    settleCall(session.lock, spend, { record, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens });
    writeLock(session);
  }
  return reply;
}

function contextOf(session: Session, catalog: TranslationCatalog): BriefContext {
  return { en: session.en, product: session.product.brief ?? '', keep: session.keep, catalog };
}

const check = (session: Session, tag: string, unit: Unit, message: string): string[] =>
  validate(message, { key: unit.key, tag, english: unit.english, source: session.source, keep: session.keep });

/** One review call over `states`; returns the answer per key and the verdict. */
async function review(session: Session, tag: string, batch: { states: State[]; features: readonly string[]; catalog: TranslationCatalog; cells: Cells; first?: true }) {
  let items: ReviewItem[] = batch.states.map((s) => ({
    ...itemOf(s.unit, s.problems.length > 0 ? s.problems.join('; ') : undefined),
    translation: s.current,
  }));
  // quality-check: plants
  const plants = session.quality?.plants;
  // quality-check: plants
  if (plants !== undefined) items = items.map((item) => reviewEnglish(plants, item));
  const input = briefFor(contextOf(session, batch.catalog), tag, { keys: items.map((i) => i.key), features: batch.features });
  // quality-check: error-reports
  const spans = batch.first === true && session.quality?.malformed !== undefined && wantsSpans(tag);
  let prompt = reviewPrompt(input, items);
  // quality-check: error-reports
  if (spans) prompt = reviewPrompt(input, items, { extra: SPAN_ANSWER });
  const request = {
    kind: 'review' as const,
    language: tag,
    cell: batch.cells.reviewer,
    prompt,
    items,
    // quality-check: error-reports
    ...(spans ? { spans: true as const } : {}),
  };
  const reply = await call(session, request, () => session.options.client.review(request));
  const answer = parseReview(reply.text);
  // quality-check: error-reports
  const parsed = spans ? parseSpans(reply.text, items) : undefined;
  // quality-check: both
  if (batch.first === true) {
    reportCall(session, {
      request,
      reply,
      // quality-check: error-reports
      ...(parsed === undefined ? {} : { spans: parsed }),
    });
  }
  const verdict: Judged = { ...answer.verdict, cell: request.cell };
  return {
    verdict,
    byKey: new Map(answer.items.map((item) => [item.key, item])),
    // quality-check: error-reports
    items,
    // quality-check: error-reports
    ...(parsed === undefined ? {} : { spans: parsed }),
  };
}

/** One batch as `runBatch` takes it: its units, its catalog, the cells it runs on and its review rounds. */
interface BatchRun extends Batch {
  readonly catalog: TranslationCatalog;
  readonly cells: Cells;
  /** Per key, why it is asked again. */
  readonly notes?: ReadonlyMap<string, string>;
  /** Review rounds: 2, or 1 on the option-C retry (one translate and one review call). */
  readonly rounds?: number;
  // quality-check: both
  /** A first-pass batch: the quality checks act on its translate call and first review only. */
  readonly first?: true;
}

/** Translates, validates and reviews one batch; returns the final state of each unit and the batch's verdict. */
async function runBatch(session: Session, tag: string, batch: BatchRun): Promise<Done> {
  const items: Item[] = batch.units.map((u) => itemOf(u, batch.notes?.get(u.key)));
  const input = briefFor(contextOf(session, batch.catalog), tag, { keys: items.map((i) => i.key), features: batch.features });
  const request = { kind: 'translate' as const, language: tag, cell: batch.cells.translator, prompt: translatePrompt(input, items), items };
  const reply = await call(session, request, () => session.options.client.translate(request));
  // quality-check: both
  if (batch.first === true) reportCall(session, { request, reply });
  const answer = parseTranslate(reply.text);
  let verdict: Judged = { ...answer.verdict, cell: request.cell };
  const byKey = new Map(answer.items.map((item) => [item.key, item.message]));
  // quality-check: plants
  const planted = (key: string): boolean => session.quality?.plants?.planted.has(key) === true;
  const doubts = session.doubts.get(tag) ?? new Map<string, string>();
  for (const item of answer.items) if (item.doubt !== undefined) doubts.set(item.key, item.doubt);
  // quality-check: plants
  for (const key of session.quality?.plants?.planted.keys() ?? []) doubts.delete(key);
  if (doubts.size > 0) session.doubts.set(tag, doubts);
  // quality-check: plants
  const omitted = batch.units.filter((unit) => planted(unit.key) && !byKey.has(unit.key)).map((unit) => unit.key);
  // quality-check: plants
  if (session.quality?.plants !== undefined && omitted.length > 0) {
    missOmitted(session.quality.plants, session.lock, {
      tag,
      cell: batch.cells.translator,
      keys: omitted,
      ...(session.quality.report === undefined ? {} : { report: session.quality.report }),
    });
  }
  const states: State[] = batch.units
    // quality-check: plants
    .filter((unit) => !planted(unit.key) || byKey.has(unit.key))
    .map((unit) => {
      const message = byKey.get(unit.key) ?? '';
      const problems = byKey.has(unit.key) ? check(session, tag, unit, message) : ['the translator returned no translation'];
      // quality-check: plants
      if (planted(unit.key)) problems.length = 0;
      return { unit, first: message, current: message, problems, cells: batch.cells, ...(problems.length === 0 ? { valid: message } : {}) };
    });
  // Round 1: every unit; round 2: the units corrected or still failing.
  const rounds = batch.rounds ?? session.options.rounds ?? 2;
  let pending = states;
  for (let round = 1; round <= rounds && pending.length > 0; round += 1) {
    // quality-check: both
    const first = round === 1 && batch.first === true;
    const reviewed = await review(session, tag, {
      states: pending,
      features: batch.features,
      catalog: batch.catalog,
      cells: batch.cells,
      // quality-check: both
      ...(first ? { first: true as const } : {}),
    });
    // quality-check: plants
    const plants = first ? session.quality?.plants : undefined;
    // quality-check: plants
    if (plants !== undefined) {
      splitPlants(plants, session.lock, {
        tag,
        cell: batch.cells.translator,
        states: pending,
        answers: reviewed.byKey,
        ...(session.quality?.report === undefined ? {} : { report: session.quality.report }),
        // quality-check: error-reports
        ...(reviewed.spans === undefined ? {} : { spans: reviewed.spans.byKey }),
      });
    }
    // quality-check: error-reports
    if (reviewed.spans !== undefined) recordReviewed(session, tag, { cell: batch.cells.translator, pending, reviewed: { items: reviewed.items, spans: reviewed.spans } });
    verdict = lower(verdict, reviewed.verdict);
    const next: State[] = [];
    for (const state of pending) {
      const answer = reviewed.byKey.get(state.unit.key);
      if (answer?.result === 'pass' && state.problems.length === 0) {
        state.result = state.current === state.first ? 'pass' : 'corrected';
        continue;
      }
      if (answer?.result === 'corrected' && answer.message !== undefined) {
        state.current = answer.message;
        state.problems = check(session, tag, state.unit, answer.message);
        if (state.problems.length === 0) state.valid = answer.message;
        state.reason = answer.reason ?? 'corrected without a reason';
      } else if (answer === undefined) state.reason = 'the reviewer returned no judgement';
      else state.reason = `passed, but ${state.problems.join('; ')}`;
      if (round === rounds) state.result = 'disputed';
      else next.push(state);
    }
    pending = next;
  }
  return { states, verdict };
}

// quality-check: error-reports
/** Adds a first review's items to the language's error-report totals. */
function recordReviewed(session: Session, tag: string, input: { cell: Cell; pending: readonly State[]; reviewed: { items: readonly ReviewItem[]; spans: ParsedSpans } }): void {
  const keys = new Set(input.pending.map((s) => s.unit.key));
  const { report, malformed } = session.quality ?? {};
  malformed?.set(tag, (malformed.get(tag) ?? 0) + input.reviewed.spans.malformed);
  const items = input.reviewed.items.filter((item) => keys.has(item.key));
  recordSpans(session.lock, tag, { cell: input.cell, items, spans: input.reviewed.spans, ...(report === undefined ? {} : { report }) });
}

/** The literal text of `message` as `key`'s translation: what language-ID reads. */
function literalText(session: Session, tag: string, state: State): { key: string; text: string } {
  const { key } = state.unit;
  const compiled = compileTranslation({ [key]: state.valid as string }, { locale: tag, source: session.source });
  return { key, text: textOf(compiled.catalog[key]) };
}

interface Done {
  readonly states: State[];
  readonly verdict: Judged;
}

/**
 * Language-ID of one reviewed batch (Tiers 2–3): each passage labelled outside the accepted labels has its keys
 * translated and reviewed once more with a corrective note; the same passages are labelled again, and a key in one
 * still mislabelled keeps the label it read.
 */
async function languageId(session: Session, tag: string, batch: BatchRun, done: Done): Promise<Done> {
  const { lid } = session.options;
  if (lid === undefined || !labelled(tag)) return done;
  const byKey = new Map(done.states.map((s) => [s.unit.key, s]));
  const texts = (keys: readonly string[]) => keys.flatMap((k) => (byKey.get(k)?.valid === undefined ? [] : [literalText(session, tag, byKey.get(k) as State)]));
  const first = await mislabelled(lid, tag, passages(texts(done.states.map((s) => s.unit.key))));
  if (first.length === 0) return done;
  const notes = new Map(first.flatMap(({ passage, label }) => passage.keys.map((k) => [k, correctiveNote(tag, label)] as const)));
  const units = done.states.filter((s) => notes.has(s.unit.key)).map((s) => s.unit);
  const retry = await runBatch(session, tag, { units, features: batch.features, catalog: batch.catalog, cells: batch.cells, notes });
  for (const state of retry.states) if (state.valid !== undefined) byKey.set(state.unit.key, state);
  const again = await mislabelled(lid, tag, first.map(({ passage }) => ({ keys: passage.keys, text: texts(passage.keys).map((t) => t.text).join(' ') })));
  for (const { passage, label } of again) for (const key of passage.keys) (byKey.get(key) as State).lid = label;
  return { states: done.states.map((s) => byKey.get(s.unit.key) as State), verdict: lower(done.verdict, retry.verdict) };
}

/**
 * The option-C retry (decisions.md PD-27): the keys still disputed or mislabelled, or every key after a `cannot`
 * verdict, translated and reviewed once on the retry row. A retried key with a valid version takes it, with the
 * retry's cells, and its passage is labelled again; the batch's verdict is the retry's after a `cannot`, else the
 * lower of the two. Returns the final states, the verdict and the keys retried.
 */
async function retryRow(session: Session, tag: string, input: { batch: BatchRun; done: Done }): Promise<Done & { retried: string[] }> {
  const { batch, done } = input;
  const { retry, lid } = session.options;
  const cannot = done.verdict.value === 'cannot';
  const failing = done.states.filter((s) => cannot || s.result === 'disputed' || s.lid !== undefined);
  if (retry === undefined || failing.length === 0) return { ...done, retried: [] };
  const again = await runBatch(session, tag, { units: failing.map((s) => s.unit), features: batch.features, catalog: batch.catalog, cells: retry, rounds: 1 });
  const byKey = new Map(done.states.map((s) => [s.unit.key, s]));
  const replaced = again.states.filter((s) => s.valid !== undefined);
  for (const state of replaced) byKey.set(state.unit.key, state);
  if (lid !== undefined && labelled(tag) && replaced.length > 0) {
    const pooled = passages(replaced.map((s) => literalText(session, tag, s)));
    for (const { passage, label } of await mislabelled(lid, tag, pooled)) for (const key of passage.keys) (byKey.get(key) as State).lid = label;
  }
  return {
    states: done.states.map((s) => byKey.get(s.unit.key) as State),
    verdict: cannot ? again.verdict : lower(done.verdict, again.verdict),
    retried: failing.map((s) => s.unit.key),
  };
}

/** Writes one batch's final states into the catalog and the lock; returns what was written and what was not. */
function record(session: Session, tag: string, states: readonly State[], catalog: Record<string, TranslationCatalog[string]>) {
  const entries = (session.lock.entries[tag] ??= {});
  const disputed: Outcome[] = [];
  const failed: Outcome[] = [];
  const lid: Outcome[] = [];
  let translated = 0;
  for (const state of states) {
    const { key } = state.unit;
    if (state.valid === undefined) {
      failed.push({ key, reason: state.problems.join('; ') || (state.reason ?? 'no valid translation') });
      continue;
    }
    // A key no review round reached has no result: it is written with no review record, so check reports it
    // unreviewed rather than the lock claiming a review that never ran.
    const { result } = state;
    if (result === 'disputed') disputed.push({ key, reason: state.reason ?? 'disputed' });
    catalog[key] = state.valid;
    const cell = (c: Cell) => ({ row: c.row, provider: c.provider, model: c.model });
    const { translator, reviewer, singleProvider } = state.cells;
    const entry: Entry = {
      source: sourceHash(state.unit.english),
      value: valueHash(state.valid),
      kind: 'model',
      translator: cell(translator),
      ...(result === undefined
        ? {}
        : {
            review: {
              ...cell(reviewer),
              result,
              ...(result === 'pass' || state.reason === undefined ? {} : { reason: state.reason }),
              ...(singleProvider === true ? { 'single-provider': true } : {}),
            },
          }),
      ...(state.lid === undefined ? {} : { lid: 'failed' }),
    };
    if (state.lid !== undefined) lid.push({ key, reason: `language-ID read ${state.lid}` });
    entries[key] = entry;
    translated += 1;
  }
  return { translated, disputed, failed, lid };
}

/** Recomputes `tag`'s qualification record from its entries, with `latest` as its verdict when this run judged it. */
function requalify(session: Session, tag: string, latest: Judged | undefined): void {
  const previous = session.lock.languages[tag];
  const record = languageRecord(tag, session.lock.entries[tag] ?? {}, latest === undefined ? previous?.verdict : recordedVerdict(latest));
  if (record.keys > 0 || record.verdict !== undefined || previous !== undefined) session.lock.languages[tag] = { ...previous, ...record };
}

function write(session: Session, tag: string, catalog: TranslationCatalog): void {
  const written = ordered(catalog, session.en);
  session.catalogs.set(tag, written);
  const language = {
    tag,
    catalog: written,
    // quality-check: plants
    ...(session.quality?.plants === undefined ? {} : { planted: session.quality.plants.planted }),
  };
  for (const file of writeLanguage(session.root, session, language)) session.written.add(file);
}

/** What a language's run has done so far: a stopped run still reports it. */
interface Tally {
  translated: number;
  readonly disputed: Outcome[];
  readonly failed: Outcome[];
  readonly manual: Outcome[];
  readonly lid: Outcome[];
  readonly retried: string[];
  latest?: Judged;
}

const newTally = (): Tally => ({ translated: 0, disputed: [], failed: [], manual: [], lid: [], retried: [] });

/** Whether a review of this run may run on its translator's provider (PD-18). */
const singleProvider = (session: Session): boolean => session.options.cells.singleProvider === true || session.options.retry?.singleProvider === true;

/** One language's result from its tally, with its threshold reading from the lock. */
function resultOf(session: Session, tag: string, tally: Tally): LanguageResult {
  const { latest, ...rest } = tally;
  const qualification = session.lock.languages[tag];
  const over = qualification === undefined ? undefined : overThreshold(qualification);
  return {
    ...rest,
    ...(latest === undefined ? {} : { verdict: { value: latest.value, ...(latest.reason === undefined ? {} : { reason: latest.reason }) } }),
    ...(over === undefined ? {} : { over }),
    ...(latest !== undefined && singleProvider(session) ? { singleProvider: true as const } : {}),
    ...doubtsOf(session, tag),
    // quality-check: error-reports
    ...errorReportsOf(session, tag),
    // quality-check: plants
    ...plantsOf(session, tag),
  };
}

function doubtsOf(session: Session, tag: string): Pick<LanguageResult, 'doubts'> {
  const doubts = session.doubts.get(tag);
  return doubts === undefined ? {} : { doubts: [...doubts].map(([key, reason]) => ({ key, reason })) };
}

// quality-check: error-reports
function errorReportsOf(session: Session, tag: string): Pick<LanguageResult, 'errorReports'> {
  const malformed = session.quality?.malformed;
  if (malformed === undefined || !wantsSpans(tag)) return {};
  const score = errorScore(session.lock, tag);
  if (score === undefined && !malformed.has(tag)) return {};
  return { errorReports: { malformed: malformed.get(tag) ?? 0, ...(score === undefined ? {} : { score }) } };
}

// quality-check: plants
function plantsOf(session: Session, tag: string): Pick<LanguageResult, 'plants'> {
  const plants = session.quality?.plants;
  if (plants === undefined) return {};
  const run = plants.outcomes.get(tag);
  const total = plantCounts(session.lock, tag);
  if (run === undefined && total === undefined) return {};
  const { cells: _cells, ...sum } = total ?? { cells: [] };
  return { plants: { ...(run === undefined ? {} : { run }), ...(total === undefined ? {} : { total: sum as PlantOutcome }) } };
}

async function runLanguage(session: Session, language: LanguagePlan, tally: Tally): Promise<void> {
  const { tag } = language;
  const catalog: Record<string, TranslationCatalog[string]> = { ...(session.catalogs.get(tag) as TranslationCatalog) };
  const save = (): void => {
    if (language.mode === 'model') requalify(session, tag, tally.latest);
    write(session, tag, catalog);
  };
  dropOrphans(session.lock, language, catalog);
  if (language.mode !== 'model' && language.needed.length > 0) {
    tally.translated += transform({ en: session.en, lock: session.lock, keep: session.keep }, language, catalog);
    write(session, tag, catalog);
  }
  const units = language.mode === 'model' ? language.needed : [];
  const batching = { ratio: outputRatio(tag), budget: session.options.budget ?? OUTPUT_BUDGET };
  // quality-check: plants
  const plants = session.quality?.plants;
  let planned = batches(units, batching);
  // quality-check: plants
  if (plants !== undefined) planned = insertPlants(plants, session.lock, { tag, units, batching, productKeys: new Set(Object.keys(session.en)) });
  for (const batch of planned) {
    const run: BatchRun = {
      ...batch,
      catalog,
      cells: session.options.cells,
      // quality-check: both
      first: true,
    };
    const labelledDone = await languageId(session, tag, run, await runBatch(session, tag, run));
    const done = await retryRow(session, tag, { batch: run, done: labelledDone });
    tally.latest = done.verdict;
    tally.retried.push(...done.retried);
    const recorded = record(session, tag, done.states, catalog);
    tally.translated += recorded.translated;
    tally.disputed.push(...recorded.disputed);
    tally.failed.push(...recorded.failed);
    tally.lid.push(...recorded.lid);
    save();
  }
  if (unsettled(language)) {
    const validateManual = (key: string, message: string): string[] =>
      validate(message, { key, tag, english: session.en[key] as SourceCatalog[string], source: session.source, keep: session.keep, manual: true });
    tally.manual.push(...settle({ en: session.en, lock: session.lock, validate: validateManual }, language, catalog));
    save();
  }
}

/**
 * The languages a run on `root` would label (Tiers 2–3 with model work to do), so the CLI starts GlotLID only when
 * one needs it and refuses first when the model is missing. Empty when the preflight refuses: `translate` reports it.
 */
export function labelledNeeds(root: string, only?: readonly string[]): string[] {
  const product = readProduct(root);
  const { ready } = preflight(product, 'translate');
  if (ready === undefined) return [];
  return plan(product, ready, only === undefined ? {} : { only })
    .filter((p) => p.mode === 'model' && p.needed.length > 0 && labelled(p.tag))
    .map((p) => p.tag);
}

/**
 * The file whose hold one translate run keeps for its whole length (lock/hold.ts). A second run on the product refuses
 * at once: both would spend on the same keys, and both write the go-ahead's ledger record, which the lock's per-record
 * merge (lock/shared.ts) would settle by dropping one run's calls.
 */
export const RUN_FILE = 'i18n/translate.run';

/** Runs `translate` on the product at `root`. */
export async function translate(root: string, options: RunOptions): Promise<RunResult> {
  if (!existsSync(path.join(root, 'i18n'))) return translateAlone(root, options);
  const hold = takeHold(path.join(root, RUN_FILE), { timeoutMs: 0 });
  try {
    return await translateAlone(root, options);
  } finally {
    hold.release();
  }
}

async function translateAlone(root: string, options: RunOptions): Promise<RunResult> {
  const recovered = recover(root);
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'translate');
  const empty = { calls: 0, outputTokens: 0, written: [], recovered, languages: {} };
  if (ready === undefined) return { problems, ...empty };
  const spec = product.spec as { i18n: { keep?: string[] } };
  const session: Session = {
    root,
    product,
    en: ready.en,
    source: ready.source,
    keep: spec.i18n.keep ?? [],
    lock: ready.lock,
    base: serializeLock(ready.lock),
    options,
    catalogs: new Map(product.catalogs),
    calls: 0,
    outputTokens: 0,
    written: new Set(),
    doubts: new Map(),
    // quality-check: both
    ...(options.quality === undefined ? {} : { quality: qualityOf(options.quality) }),
  };
  const languages: Record<string, LanguageResult> = {};
  const plans = plan(product, ready, options.only === undefined ? {} : { only: options.only });
  const unlabelled = options.lid === undefined ? plans.filter((p) => p.mode === 'model' && p.needed.length > 0 && labelled(p.tag)) : [];
  if (unlabelled.length > 0) {
    const refused = unlabelled.map((p) => ({
      file: `i18n/${p.tag}.json`,
      language: p.tag,
      problem: 'a Tier 2–3 language is checked by language-ID, and no language identifier was given.',
      fix: 'run gco-i18n translate, which starts GlotLID, or pass a LanguageId as `lid`.',
    }));
    return { problems: refused, ...empty };
  }
  const tallies = new Map<string, Tally>();
  let aborted: string | undefined;
  try {
    // Model languages first; then, planned again from what the run wrote, those derived from them; the pseudo-locales last.
    for (const planned of [...plans].sort((a, b) => ORDER[a.mode] - ORDER[b.mode])) {
      const language = planned.mode === 'transliterated' ? languagePlan(planned.tag, session.catalogs, ready) : planned;
      if (language.needed.length === 0 && !unsettled(language)) continue;
      const tally = newTally();
      tallies.set(language.tag, tally);
      await runLanguage(session, language, tally);
    }
  } catch (error) {
    if (!(error instanceof SpendStop) || options.spend === undefined) throw error;
    aborted = error.message;
    ledgerOf(session.lock, options.spend).aborted = aborted;
    writeLock(session);
  }
  for (const [tag, tally] of tallies) languages[tag] = resultOf(session, tag, tally);
  const result = { problems: [], calls: session.calls, outputTokens: session.outputTokens, written: [...session.written].sort(), recovered, languages };
  return aborted === undefined ? result : { ...result, aborted };
}
