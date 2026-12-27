/**
 * `translate`'s core: plan, call, validate, write. Per language, per batch: one translate call, then one review call on
 * the reviewer's cell; a correction is validated and reviewed once more, and a key still failing after those two rounds
 * is written with the reviewer's best valid version, disputed with its reason. On Tiers 2–3 language-ID follows (lid/).
 * Under the retry rule, a key still disputed or mislabelled, or the whole batch after a `cannot`
 * verdict, is then translated and reviewed once on the retry row (route.ts), and the signals are computed after it.
 * Nothing that fails a validator is written. Each batch is written with its lock entries before the next call, and each
 * call is recorded in the go-ahead's ledger before it is made (budget.ts).
 */
import { compileTranslation } from '@galanov-and-co/i18n/build';
import type { CompiledSource, SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { identicalAllowed, textOf } from '../check/validate.js';
import { translateWithGoAhead } from '../command.js';
import { serializeLock } from '../lock/format.js';
import type { Entry, Lock } from '../lock/format.js';
import { sourceHash, valueHash } from '../lock/hash.js';
import { takeHold } from '../lock/hold.js';
import { omit } from '../omit.js';
import { preflight } from '../preflight/index.js';
import type { Ready } from '../preflight/index.js';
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
import { correctiveNote, labelled, mislabelled, passageOf, passages, readText } from './lid/index.js';
import type { LanguageId, Mislabelled, Passage } from './lid/index.js';
import { keyProblems, languagePlan, plan, redoProblems } from './plan.js';
import type { LanguagePlan, Mode, PlanOptions, Unit } from './plan.js';
import { lower, overThreshold, recomputed, recordedVerdict, verdictAfter } from './qualify.js';
import type { Judged, Recorded } from './qualify.js';
import { parseReview, parseTranslate, reviewPrompt, unread } from './review.js';
import { judge, reader, received } from './rounds.js';
import type { Read, Reviewed } from './rounds.js';
import type { Cells } from './route.js';
import { dropOrphans, settle, unsettled } from './settle.js';
import { holds, transform } from './transform.js';
import { validate } from './validate.js';
import { ordered, recover, writeLanguage, writeLockFile } from './write.js';

export interface RunOptions {
  /**
   * The model client. Absent, the run calls no model (`--max-calls 0`): it writes the copies, the manual records and
   * the languages a transform writes, and names the texts it left for a model in `needsModel`.
   */
  readonly client?: ModelClient;
  /** The translator's and the reviewer's cells on the default row (route.ts); given with `client`. */
  readonly cells?: Cells;
  /** The retry row's cells; absent, there is no retry (`--category`). */
  readonly retry?: Cells;
  /** The go-ahead's caps; absent, no ledger is kept (tests). */
  readonly spend?: Spend;
  readonly only?: readonly string[];
  /** Translate the disputed keys of the languages the run covers again (plan.ts); absent, a run leaves them. */
  readonly retryDisputed?: boolean;
  /** Translate these keys again in the model languages the run covers, whatever the lock records of them (plan.ts). */
  readonly keys?: readonly string[];
  /** What was wrong with the `keys`' values, in one line: sent with each value it replaces, stored nowhere. */
  readonly note?: string;
  /**
   * Translate every key a model writes in these languages again, and only these and the languages transliterated from
   * them (plan.ts `redo`), so the run judges each whole; `only`, `keys` and `retryDisputed` are not read with it.
   */
  readonly redo?: readonly string[];
  /** Output tokens per call. */
  readonly budget?: number;
  /** The language identifier for Tiers 2–3; a run that would label a language refuses without one. */
  readonly lid?: LanguageId;
  /**
   * Review rounds per batch on the default row: 2 (the retry keeps 1). A test sets 0 to write translations no review
   * round reached.
   */
  readonly rounds?: number;
}

/** A key written disputed, or not written at all because no version passed the validators. */
export interface Outcome {
  readonly key: string;
  readonly reason: string;
}

export interface LanguageResult {
  /** Values written that differ from the value the catalog held, or where it held none. */
  readonly translated: number;
  /**
   * Keys whose value from this run (a model's answer, a transliteration, a pseudo transform) is the one the catalog
   * held: nothing to write, and the lock entry, with a model value's review record, is this run's. Absent when none.
   */
  readonly unchanged?: readonly string[];
  /** A transform, not a model, wrote the language in this run. */
  readonly transformed?: true;
  readonly disputed: readonly Outcome[];
  readonly failed: readonly Outcome[];
  /** `manual` values the validators find problems in; kept, since they are a person's. */
  readonly manual: readonly Outcome[];
  /**
   * Keys failing language-ID: those whose passage it still mislabels after the corrective retry, with the label it
   * read, and those whose earlier value failed and whose value now is in no passage it read (`UNREAD`).
   */
  readonly lid: readonly Outcome[];
  /**
   * The run's verdict: the lowest of its batches' verdicts, each the lower of translator's and
   * reviewer's, over the batches holding a unit other than those only `--keys` plans (`Unit.forced`).
   */
  readonly verdict?: Verdict;
  /**
   * The verdict on record after the run when it is not the run's (`verdict`): the run translated part of the language,
   * which lowers the verdict on record and never raises it (qualify.ts `verdictAfter`). Absent when the run's is recorded.
   */
  readonly recorded?: Verdict;
  /**
   * The verdict of the run's latest batch of units only `--keys` plans, when it is not the one on record after the run
   * (`kept`; absent when the language has none): a few named keys are no basis for a language's verdict, so it is not recorded.
   */
  readonly unrecorded?: Verdict & { readonly kept?: Verdict['value'] };
  /** Why the language is over the qualification threshold after this run (`overThreshold`); absent when it is not. */
  readonly over?: string;
  /** Keys translated again on the retry row. */
  readonly retried: readonly string[];
  /** Look-alike letters of another script written as the language's own in this run's answers (lookalikes.ts); absent when none. */
  readonly folded?: number;
  /** Reviewed on the translator's provider: only one provider was logged in. */
  readonly singleProvider?: true;
  /** The translator's `doubt` notes, the English it found ambiguous, by key; absent when it raised none. */
  readonly doubts?: readonly Outcome[];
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
  /** The languages whose disputed keys (`--retry-disputed`) or named keys (`--keys`) were left alone for their "cannot" verdict (plan.ts). */
  readonly unretried?: readonly string[];
  /** Per language, the named keys (`--keys`) left alone because their value is a person's (`manual`). */
  readonly kept?: Readonly<Record<string, readonly string[]>>;
  /** With `keys`, when no language the run covers is written by a model: the languages it covers, none translated again. */
  readonly unforced?: readonly string[];
  /** Why the run stopped before a call: the go-ahead's caps were reached (budget.ts). */
  readonly aborted?: string;
  /** Per language, the keys a run without a model left for one; absent when it left none, and on a run with a client. */
  readonly needsModel?: Readonly<Record<string, readonly string[]>>;
}

const ORDER: Readonly<Record<Mode, number>> = { model: 0, transliterated: 1, pseudo: 2 };

/** A unit's state through the review rounds. */
interface State extends Reviewed {
  readonly unit: Unit;
  /** The label language-ID still read after the corrective retry; on a version it has not read, the one it replaces. */
  lid?: string;
  /** Language-ID labelled a passage holding this version. */
  read?: true;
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
  /** Per language, the look-alike letters folded in the values this run wrote. */
  readonly folded: Map<string, number>;
}

/** Writes the lock alone: the ledger before and after a call, and an abort. */
function writeLock(session: Session): void {
  if (writeLockFile(session.root, session)) session.written.add(LOCK_FILE);
}

/** The client and the default cells of a run that calls a model; one without them plans no model work, so it never asks. */
function modelOf(session: Session): { client: ModelClient; cells: Cells } {
  const { client, cells } = session.options;
  if (client === undefined || cells === undefined) throw new Error('this run calls no model, and a text reached one');
  return { client, cells };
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

/** How the rounds read a model's message as `unit`'s translation into `tag`: folded, then validated. */
const readerOf = (session: Session, tag: string, unit: Unit): Read =>
  reader(tag, session.keep, (message) => validate(message, { key: unit.key, tag, english: unit.english, source: session.source, keep: session.keep }));

/** One review call over `states`; returns the answer per key and the verdict. */
async function review(session: Session, tag: string, batch: { states: State[]; features: readonly string[]; catalog: TranslationCatalog; cells: Cells; first?: true }) {
  const items: ReviewItem[] = batch.states.map((s) => ({
    ...itemOf(s.unit, s.problems.length > 0 ? s.problems.join('; ') : undefined),
    translation: s.current,
  }));
  const input = briefFor(contextOf(session, batch.catalog), tag, { keys: items.map((i) => i.key), features: batch.features });
  const prompt = reviewPrompt(input, items);
  const request = {
    kind: 'review' as const,
    language: tag,
    cell: batch.cells.reviewer,
    prompt,
    items,
  };
  const reply = await call(session, request, () => modelOf(session).client.review(request));
  const answer = parseReview(reply.text);
  const verdict: Judged = { ...answer.verdict, cell: request.cell };
  return {
    verdict,
    byKey: new Map(answer.items.map((item) => [item.key, item])),
  };
}

/** One batch as `runBatch` takes it: its units, its catalog, the cells it runs on and its review rounds. */
interface BatchRun extends Batch {
  readonly catalog: TranslationCatalog;
  readonly cells: Cells;
  /** Per key, why it is asked again. */
  readonly notes?: ReadonlyMap<string, string>;
  /** Review rounds: 2, or 1 on the retry (one translate and one review call). */
  readonly rounds?: number;
}

/** Translates, validates and reviews one batch; returns the final state of each unit and the batch's verdict. */
async function runBatch(session: Session, tag: string, batch: BatchRun): Promise<Done> {
  const items: Item[] = batch.units.map((u) => itemOf(u, batch.notes?.get(u.key)));
  const input = briefFor(contextOf(session, batch.catalog), tag, { keys: items.map((i) => i.key), features: batch.features });
  const request = { kind: 'translate' as const, language: tag, cell: batch.cells.translator, prompt: translatePrompt(input, items), items };
  const reply = await call(session, request, () => modelOf(session).client.translate(request));
  const answer = parseTranslate(reply.text);
  let verdict: Judged = { ...answer.verdict, cell: request.cell };
  const byKey = new Map(answer.items.map((item) => [item.key, item.message]));
  const doubts = session.doubts.get(tag) ?? new Map<string, string>();
  for (const item of answer.items) if (item.doubt !== undefined) doubts.set(item.key, item.doubt);
  if (doubts.size > 0) session.doubts.set(tag, doubts);
  const states: State[] = batch.units.map((unit) => ({ unit, cells: batch.cells, ...received(byKey.get(unit.key), readerOf(session, tag, unit)) }));
  // Round 1: every unit; round 2: the units corrected or still failing.
  const rounds = batch.rounds ?? session.options.rounds ?? 2;
  let pending = states;
  for (let round = 1; round <= rounds && pending.length > 0; round += 1) {
    const reviewed = await review(session, tag, {
      states: pending,
      features: batch.features,
      catalog: batch.catalog,
      cells: batch.cells,
    });
    verdict = lower(verdict, reviewed.verdict);
    pending = pending.filter((state) => !judge(state, reviewed.byKey.get(state.unit.key), { last: round === rounds, read: readerOf(session, tag, state.unit) }));
  }
  return { states, verdict };
}

/**
 * What language-ID reads of `state`'s version: its literal text without the `keep` terms (lid/); nothing for a value
 * equal to the English that its key allows (`identicalAllowed`), which carries none of the language's own text.
 */
function lidText(session: Session, tag: string, state: State): { key: string; text: string } {
  const { key, english } = state.unit;
  if (identicalAllowed(english) && state.valid === english.message) return { key, text: '' };
  const compiled = compileTranslation({ [key]: state.valid! }, { locale: tag, source: session.source });
  return { key, text: readText(textOf(compiled.catalog[key]), session.keep) };
}

interface Done {
  readonly states: State[];
  readonly verdict: Judged;
}

/**
 * Why a key no passage held still fails language-ID. A failure is cleared only by a passage that passes: a batch
 * whose values hold under `PASSAGE` code points makes none, so it says nothing of a key whose value failed before.
 * A failure on record is of the value the catalog held: where it held none for the key when the batch was recorded,
 * the lock's record keeps none. A failure read in this run stays.
 */
export const UNREAD = 'language-ID failed its earlier value and read no passage holding this one (60 characters make one): name it with more keys in --keys';

/** Records what language-ID read of `pooled`: each key's version as read, with its passage's label when `failed` holds it. */
function labelStates(byKey: ReadonlyMap<string, State>, pooled: readonly Passage[], failed: readonly Mislabelled[]): void {
  for (const passage of pooled) {
    for (const key of passage.keys) {
      const state = byKey.get(key)!;
      state.read = true;
      delete state.lid;
    }
  }
  for (const { passage, label } of failed) for (const key of passage.keys) (byKey.get(key)!).lid = label;
}

/**
 * Language-ID of one reviewed batch (Tiers 2–3): each passage labelled outside the accepted labels has its keys
 * translated and reviewed once more with a corrective note; the same passages are labelled again, and a key in one
 * still mislabelled keeps the label it read.
 */
async function languageId(session: Session, tag: string, input: { batch: BatchRun; done: Done }): Promise<Done> {
  const { batch, done } = input;
  const { lid } = session.options;
  if (lid === undefined || !labelled(tag)) return done;
  const byKey = new Map(done.states.map((s) => [s.unit.key, s]));
  const texts = (keys: readonly string[]) => keys.flatMap((k) => (byKey.get(k)?.valid === undefined ? [] : [lidText(session, tag, byKey.get(k)!)]));
  const pooled = passages(texts(done.states.map((s) => s.unit.key)));
  const first = await mislabelled(lid, tag, pooled);
  labelStates(byKey, pooled, first);
  if (first.length === 0) return done;
  const notes = new Map(first.flatMap(({ passage, label }) => passage.keys.map((k) => [k, correctiveNote(tag, label)] as const)));
  const units = done.states.filter((s) => notes.has(s.unit.key)).map((s) => s.unit);
  const retry = await runBatch(session, tag, { units, features: batch.features, catalog: batch.catalog, cells: batch.cells, notes });
  for (const state of retry.states) if (state.valid !== undefined) byKey.set(state.unit.key, state);
  const again = await mislabelled(lid, tag, first.map(({ passage }) => passageOf(texts(passage.keys))));
  labelStates(byKey, pooled, again);
  return { states: done.states.map((s) => byKey.get(s.unit.key)!), verdict: lower(done.verdict, retry.verdict) };
}

/**
 * The retry: the keys still disputed or mislabelled, or every key after a `cannot` verdict, translated and reviewed
 * once on the retry row. A retried key with a valid version takes it, with the retry's cells, and its passage is
 * labelled again; the batch's verdict is the retry's after a `cannot` the retry answered readably, else the lower of
 * the two. Returns the final states, the verdict and the keys retried.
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
  for (const state of replaced) {
    // The version replaces one language-ID mislabelled: the failure is its own until a passage holding it is read.
    const before = (byKey.get(state.unit.key)!).lid;
    if (before !== undefined) state.lid = before;
    byKey.set(state.unit.key, state);
  }
  if (lid !== undefined && labelled(tag) && replaced.length > 0) {
    const pooled = passages(replaced.map((s) => lidText(session, tag, s)));
    labelStates(byKey, pooled, await mislabelled(lid, tag, pooled));
  }
  return {
    states: done.states.map((s) => byKey.get(s.unit.key)!),
    verdict: cannot && !unread(again.verdict) ? again.verdict : lower(done.verdict, again.verdict),
    retried: failing.map((s) => s.unit.key),
  };
}

/**
 * Writes one batch's final states into the catalog and the lock; returns what was written, what was not, and the keys
 * whose value is the one the catalog held.
 */
function record(session: Session, tag: string, input: { states: readonly State[]; catalog: Record<string, TranslationCatalog[string]> }) {
  const { states, catalog } = input;
  const entries = (session.lock.entries[tag] ??= {});
  const disputed: Outcome[] = [];
  const failed: Outcome[] = [];
  const lid: Outcome[] = [];
  const unchanged: string[] = [];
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
    if (holds(catalog[key], state.valid)) unchanged.push(key);
    else translated += 1;
    const held = Object.hasOwn(catalog, key);
    catalog[key] = state.valid;
    // Counted where the value is written: a folded answer that is refused or replaced adds nothing.
    if ((state.folded ?? 0) > 0) session.folded.set(tag, (session.folded.get(tag) ?? 0) + (state.folded!));
    const cell = (c: Cell) => ({ row: c.row, provider: c.provider, model: c.model });
    const { translator, reviewer, singleProvider } = state.cells;
    // No passage held this version: a failure read on the one it replaces stays, whether read in this run or recorded
    // for the value the catalog held, unless language-ID does not label the language or the version has no text for it
    // to read without the keep terms. A failure is of a value: where the catalog held none for the key, the lock's record
    // keeps none.
    const earlier = state.lid !== undefined || (held && entries[key]?.['lid'] === 'failed');
    const unread = state.read !== true && labelled(tag) && earlier && lidText(session, tag, state).text !== '';
    const read = state.lid === undefined ? undefined : `language-ID read ${state.lid}`;
    const mislabel = state.read === true ? read : unread ? UNREAD : undefined;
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
      ...(mislabel === undefined ? {} : { lid: 'failed' }),
    };
    if (mislabel !== undefined) lid.push({ key, reason: mislabel });
    entries[key] = entry;
  }
  return { translated, unchanged, disputed, failed, lid };
}

/** What the verdict on record after a write rests on: the one before the run, the run's so far, and whether it is whole. */
interface Judgement {
  readonly before: Recorded | undefined;
  readonly run: Judged | undefined;
  /** The run planned every key a model writes in the language as its own work, and judged every batch of it in full. */
  readonly whole: boolean;
}

/**
 * Recomputes `tag`'s qualification record from its entries (`recomputed`), with the verdict `verdictAfter` gives
 * `judgement`.
 */
function requalify(session: Session, tag: string, judgement: Judgement): void {
  const previous = session.lock.languages[tag];
  const { before, run, whole } = judgement;
  const verdict = verdictAfter(before, run === undefined ? undefined : recordedVerdict(run), whole);
  const record = recomputed(tag, session.lock.entries[tag] ?? {}, { previous, verdict });
  if (record.keys > 0 || record.verdict !== undefined || previous !== undefined) session.lock.languages[tag] = record;
}

function write(session: Session, tag: string, catalog: TranslationCatalog): void {
  const written = ordered(catalog, session.en);
  session.catalogs.set(tag, written);
  const language = {
    tag,
    catalog: written,
  };
  for (const file of writeLanguage(session.root, session, language)) session.written.add(file);
}

/** What a language's run has done so far: a stopped run still reports it. */
interface Tally {
  translated: number;
  readonly unchanged: string[];
  readonly disputed: Outcome[];
  readonly failed: Outcome[];
  readonly manual: Outcome[];
  readonly lid: Outcome[];
  readonly retried: string[];
  /** Set when a transform, not a model, wrote the language. */
  transformed?: true;
  /** The language's verdict from this run: the lowest of its batches holding a unit other than those only `--keys` plans. */
  latest?: Judged;
  /** The verdict of the latest batch of units only `--keys` plans: not the language's. */
  aside?: Judged;
}

const newTally = (): Tally => ({ translated: 0, unchanged: [], disputed: [], failed: [], manual: [], lid: [], retried: [] });

/** Whether a review of this run may run on its translator's provider. */
const singleProvider = (session: Session): boolean => session.options.cells?.singleProvider === true || session.options.retry?.singleProvider === true;

/** One language's result from its tally, with its threshold reading from the lock. */
function resultOf(session: Session, tag: string, tally: Tally): LanguageResult {
  const { latest, aside, unchanged: same, ...rest } = tally;
  const qualification = session.lock.languages[tag];
  const over = qualification === undefined ? undefined : overThreshold(qualification);
  const shown = (judged: Verdict): Verdict => ({ value: judged.value, ...(judged.reason === undefined ? {} : { reason: judged.reason }) });
  const held = qualification?.verdict;
  const kept = held?.value;
  return {
    ...rest,
    ...(same.length > 0 ? { unchanged: same } : {}),
    ...(latest === undefined ? {} : { verdict: shown(latest) }),
    ...(latest === undefined || held === undefined || kept === latest.value ? {} : { recorded: shown(held) }),
    ...(aside === undefined || aside.value === kept ? {} : { unrecorded: { ...shown(aside), ...(kept === undefined ? {} : { kept }) } }),
    ...(over === undefined ? {} : { over }),
    ...((latest ?? aside) !== undefined && singleProvider(session) ? { singleProvider: true as const } : {}),
    ...doubtsOf(session, tag),
    ...(session.folded.has(tag) ? { folded: session.folded.get(tag)! } : {}),
  };
}

function doubtsOf(session: Session, tag: string): Pick<LanguageResult, 'doubts'> {
  const doubts = session.doubts.get(tag);
  return doubts === undefined ? {} : { doubts: [...doubts].map(([key, reason]) => ({ key, reason })) };
}

async function runLanguage(session: Session, language: LanguagePlan, tally: Tally): Promise<void> {
  const { tag } = language;
  const catalog: Record<string, TranslationCatalog[string]> = { ...(session.catalogs.get(tag) as TranslationCatalog) };
  const before = session.lock.languages[tag]?.verdict;
  const units = language.mode === 'model' ? language.needed : [];
  const batching = { ratio: outputRatio(tag), budget: session.options.budget ?? OUTPUT_BUDGET };
  const planned = batches(units, batching);
  /**
   * Batches judged in full: finished, every unit written and the verdict read. A run stopped before its last batch, a
   * key left unwritten or a verdict not read (`unread`) judged part of the language, so it cannot replace the verdict.
   */
  let judged = 0;
  /**
   * Every catalog write of a run. An entry describes a value the catalog holds, so the entry of each key `catalog`
   * lacks goes with the write and at no other point, but for the `manual` entry of a key English still has. Left in the
   * lock, the entry of a key English still has, unless it is `manual`, has the Owned row refuse the written catalog as
   * deleting the key, but for a pseudo-locale's. The `manual` entry stays, so the value put back is `stale` where its
   * English has changed. The mark is the catalog's and the kind is the entry's: an entry that is not `manual` goes like
   * any other, whatever mark its value carries. A model language's qualification record is recomputed from the entries
   * left.
   */
  const save = (): void => {
    const entries = session.lock.entries[tag] ?? {};
    for (const [key, entry] of Object.entries(entries)) {
      const kept = entry.kind === 'manual' && Object.hasOwn(session.en, key);
      if (!Object.hasOwn(catalog, key) && !kept) delete entries[key];
    }
    if (language.mode === 'model') requalify(session, tag, { before, run: tally.latest, whole: language.whole === true && judged === planned.length });
    write(session, tag, catalog);
  };
  dropOrphans(language, catalog);
  if (language.mode !== 'model' && language.needed.length > 0) {
    const transformed = transform({ en: session.en, lock: session.lock, keep: session.keep }, language, catalog);
    tally.transformed = true;
    tally.translated += transformed.written;
    tally.unchanged.push(...transformed.unchanged);
    save();
  }
  for (const batch of planned) {
    const run: BatchRun = {
      ...batch,
      catalog,
      cells: modelOf(session).cells,
    };
    const labelledDone = await languageId(session, tag, { batch: run, done: await runBatch(session, tag, run) });
    const finished = await retryRow(session, tag, { batch: run, done: labelledDone });
    // A batch whose every unit only `--keys` plans judges a few named keys, not the language: its verdict is set aside.
    if (batch.units.every((unit) => unit.forced === true)) tally.aside = finished.verdict;
    else tally.latest = lower(tally.latest, finished.verdict);
    tally.retried.push(...finished.retried);
    const recorded = record(session, tag, { states: finished.states, catalog });
    if (recorded.failed.length === 0 && !unread(finished.verdict)) judged += 1;
    tally.translated += recorded.translated;
    tally.unchanged.push(...recorded.unchanged);
    tally.disputed.push(...recorded.disputed);
    tally.failed.push(...recorded.failed);
    tally.lid.push(...recorded.lid);
    save();
  }
  if (unsettled(language)) {
    const validateManual = (key: string, message: string): string[] =>
      validate(message, { key, tag, english: session.en[key]!, source: session.source, keep: session.keep, manual: true });
    tally.manual.push(...settle({ en: session.en, lock: session.lock, validate: validateManual }, language, catalog));
    save();
  }
}

/** The plan options a run's options name. */
export const planOptions = (options: Pick<RunOptions, 'only' | 'retryDisputed' | 'keys' | 'note' | 'redo'>): PlanOptions =>
  options.redo !== undefined
    ? { only: options.redo, redo: true }
    : {
        ...(options.only === undefined ? {} : { only: options.only }),
        ...(options.retryDisputed === true ? { retryDisputed: true } : {}),
        ...(options.keys === undefined ? {} : { keys: options.keys }),
        ...(options.note === undefined ? {} : { note: options.note }),
      };

/**
 * The languages a run on `root` would label (Tiers 2–3 with model work to do), so the CLI starts GlotLID only when
 * one needs it and refuses first when the model is missing. Empty when the preflight refuses: `translate` reports it.
 */
export function labelledNeeds(root: string, options: PlanOptions = {}): string[] {
  const product = readProduct(root);
  const { ready } = preflight(product, 'translate');
  if (ready === undefined) return [];
  return plan(product, ready, options)
    .filter((p) => p.mode === 'model' && p.needed.length > 0 && labelled(p.tag))
    .map((p) => p.tag);
}

/**
 * The file whose hold one translate run keeps for its whole length (lock/hold.ts). A second run on the product refuses
 * at once: both would spend on the same keys, and both write the go-ahead's ledger record, which the lock's per-record
 * merge (lock/shared.ts) would settle by dropping one run's calls.
 */
export const RUN_FILE = 'i18n/translate.run';

/**
 * `plans` as a run without a model carries them out, and the keys it leaves for one, by language. A model language keeps
 * its copies, manual records and dropped keys. It judges nothing, so no verdict of its own is recorded (`whole`).
 */
function withoutModel(plans: readonly LanguagePlan[]): { plans: LanguagePlan[]; needsModel: Record<string, string[]> } {
  const needsModel: Record<string, string[]> = {};
  const kept = plans.map((language): LanguagePlan => {
    if (language.mode !== 'model' || language.needed.length === 0) return language;
    needsModel[language.tag] = language.needed.map((unit) => unit.key);
    return { ...omit(language, 'whole'), needed: [] };
  });
  return { plans: kept, needsModel };
}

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

/**
 * A transliterated language's plan from the values its source holds now. A run without a model leaves out each key its
 * source still needs one for: the value there is for an earlier English, and the run that replaces it derives this one.
 */
function derivedPlan(session: Session, ready: Ready, { tag, from }: LanguagePlan): LanguagePlan {
  const language = languagePlan(tag, { catalogs: session.catalogs, ready });
  if (session.options.client !== undefined || from === undefined) return language;
  const waiting = new Set(languagePlan(from, { catalogs: session.catalogs, ready }).needed.map((unit) => unit.key));
  return { ...language, needed: language.needed.filter((unit) => !waiting.has(unit.key)) };
}

async function translateAlone(root: string, options: RunOptions): Promise<RunResult> {
  const recovered = recover(root);
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'translate');
  const empty = { calls: 0, outputTokens: 0, written: [], recovered, languages: {} };
  if (ready === undefined) return { problems, ...empty };
  const unnameable = options.redo === undefined ? keyProblems(ready.en, options.keys) : redoProblems(ready.languages, options.redo);
  if (unnameable.length > 0) return { problems: unnameable, ...empty };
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
    folded: new Map(),
  };
  const languages: Record<string, LanguageResult> = {};
  const every = plan(product, ready, planOptions(options));
  const { plans, needsModel } = options.client === undefined ? withoutModel(every) : { plans: every, needsModel: {} };
  const unlabelled = options.lid === undefined ? plans.filter((p) => p.mode === 'model' && p.needed.length > 0 && labelled(p.tag)) : [];
  if (unlabelled.length > 0) {
    const refused = unlabelled.map((p) => ({
      file: `i18n/${p.tag}.json`,
      language: p.tag,
      problem: 'a Tier 2–3 language is checked by language-ID, and no language identifier was given.',
      fix: `run ${translateWithGoAhead()}, which starts GlotLID, or pass a LanguageId as \`lid\`.`,
    }));
    return { problems: refused, ...empty };
  }
  const tallies = new Map<string, Tally>();
  let aborted: string | undefined;
  try {
    // Model languages first; then, planned again from what the run wrote, those derived from them; the pseudo-locales last.
    for (const planned of [...plans].sort((a, b) => ORDER[a.mode] - ORDER[b.mode])) {
      const language = planned.mode === 'transliterated' ? derivedPlan(session, ready, planned) : planned;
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
  const unretried = plans.filter((p) => p.unretried !== undefined).map((p) => p.tag);
  const kept = Object.fromEntries(plans.flatMap((p) => (p.kept === undefined ? [] : [[p.tag, p.kept] as const])));
  const named = options.redo === undefined && (options.keys ?? []).length > 0;
  const result = {
    problems: [],
    calls: session.calls,
    outputTokens: session.outputTokens,
    written: [...session.written].sort(),
    recovered,
    languages,
    ...(unretried.length > 0 ? { unretried } : {}),
    ...(Object.keys(kept).length > 0 ? { kept } : {}),
    ...(named && plans.every((p) => p.mode !== 'model') ? { unforced: plans.map((p) => p.tag) } : {}),
    ...(Object.keys(needsModel).length > 0 ? { needsModel } : {}),
  };
  return aborted === undefined ? result : { ...result, aborted };
}
