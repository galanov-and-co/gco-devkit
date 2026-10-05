/**
 * Step 9's re-review (decisions.md PD-133 item 3, PD-134): step 5's final translations of a language's 128 keys
 * reviewed again on Claude alone under PD-129's cross-model rule, then judged as step 5 was (`report.ts` `judge()`).
 * It lives only in the drill: nothing here ships.
 *
 * Each key goes by the cell step 5's lock says translated it:
 *
 * - **First-pass keys** (the default row's translator, Opus): the default row's reviewer (Fable) reviews them in two
 *   rounds, as `translate` reviews a batch; language-ID labels the batch's passages and a mislabelled passage's keys
 *   are translated again with the corrective note and reviewed (Opus, then Fable), and the same passages labelled
 *   again; then the option-C retry (Fable translates, Opus reviews, one round) takes the keys still disputed or
 *   mislabelled, or every key after a `cannot` verdict, as `translate`'s `retryRow` does.
 * - **Retried keys** (the retry row's translator, Fable, in step 5): the retry row's reviewer (Opus) reviews them in
 *   one round and language-ID labels them again. They take no second retry.
 *
 * A correction is kept only when it passes `translate`'s validators. A batch's verdict is the lower of its calls'
 * (`lower`), a `cannot` replaced by its retry's, as in `translate`. The language's verdict is the lower of step 5's
 * translator's own verdict (`translatorVerdict`) and the latest batch's, step 5's rule, so the 34 are judged as the
 * other languages were (the coordinator's ruling on PD-134). The latest batch is step 5's last, as `batches` cut the
 * language's keys for it: the re-review splits that batch by group, so its verdict is the lower of every re-review
 * batch holding any of its keys. `strictest` keeps the lower of the translator's and every batch's beside it.
 *
 * Every call goes through `Spender`: the go-ahead's ledger, in a lock of the re-review's own, written before and
 * after each call. The lock also takes each language's entries and record, so `lid-rates.ts` and `judge()` read the
 * re-reviewed catalogs as they read step 5's.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { compileSource, compileTranslation } from '@galanov-and-co/i18n/build';
import type { CompiledSource, SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { textOf } from '../src/check/validate.js';
import { takeHold } from '../src/lock/hold.js';
import { readLock, writeLock } from '../src/lock/format.js';
import type { Entry, LanguageRecord, Lock, ModelCell } from '../src/lock/format.js';
import { messageOf, sourceHash, valueHash } from '../src/lock/hash.js';
import { batches, outputRatio } from '../src/translate/batch.js';
import { ledgerOf, SpendStop } from '../src/translate/budget.js';
import type { Ledger } from '../src/translate/budget.js';
import type { Batch } from '../src/translate/batch.js';
import { briefFor, itemOf, translatePrompt } from '../src/translate/brief.js';
import type { Cell, Item, ReviewItem } from '../src/translate/client.js';
import { correctiveNote, labelled, mislabelled, passages } from '../src/translate/lid/index.js';
import type { LanguageId, Mislabelled, Passage } from '../src/translate/lid/index.js';
import type { Unit } from '../src/translate/plan.js';
import { languageRecord, lower, recordedVerdict } from '../src/translate/qualify.js';
import type { Judged } from '../src/translate/qualify.js';
import { parseReview, parseTranslate, reviewPrompt } from '../src/translate/review.js';
import { RETRY_ROW } from '../src/translate/route.js';
import { RUN_FILE } from '../src/translate/run.js';
import type { Cells } from '../src/translate/route.js';
import { validate } from '../src/translate/validate.js';
import { retriedOn, Spender, writeJson } from './arms.js';
import { remaining, selfReviews, spentIn } from './run.js';

/** The re-review's cells: the default row (Opus translates, Fable reviews) and the retry row (Fable translates, Opus reviews). */
export interface RereviewCells {
  readonly first: Cells;
  readonly retry: Cells;
}

/** One language as step 5 left it. */
export interface Step5Language {
  readonly tag: string;
  readonly en: SourceCatalog;
  readonly product: string;
  readonly keep: readonly string[];
  readonly catalog: TranslationCatalog;
  readonly entries: Readonly<Record<string, Entry>>;
  readonly recorded: LanguageRecord | undefined;
}

type Verdict = NonNullable<LanguageRecord['verdict']>;

/**
 * Step 5's translator's own verdict, where the lock can give it. The lock records one verdict per language, the
 * latest batch's lower of its calls', with the cell that returned it (ties to the earlier call, the translator's). A
 * cell that is its row's translator (`cells`: the default row's or the retry row's) returned the value itself, so no
 * review set it: the value stands as the translator's. Any other cell's value is a review's (step 5's reviews were
 * Codex's), and the lock keeps no translator verdict apart from it, so there is none.
 */
export function translatorVerdict(recorded: LanguageRecord | undefined, cells: RereviewCells): { verdict?: Verdict; why: string } {
  const verdict = recorded?.verdict;
  if (verdict === undefined) return { why: 'step 5 recorded no verdict' };
  const translators = [cells.first.translator, cells.retry.translator];
  if (!translators.some((t) => t.row === verdict.row && t.provider === verdict.provider && t.model === verdict.model)) {
    return { why: `step 5's verdict is ${verdict.provider} ${verdict.model}'s on ${verdict.row}, not its row's translator, so a review's; the lock keeps no translator verdict apart from it` };
  }
  return { verdict, why: `step 5's verdict, returned by ${verdict.provider} ${verdict.model}, ${verdict.row}'s translator` };
}

/** Whether `a` and `b` are one provider's one model. */
const sameModel = (a: { provider: string; model: string }, b: { provider: string; model: string }): boolean => a.provider === b.provider && a.model === b.model;

/** A key's state through the re-review. */
interface State {
  readonly unit: Unit;
  /** The text the round started from. */
  readonly first: string;
  current: string;
  valid?: string;
  problems: string[];
  result?: 'pass' | 'corrected' | 'disputed';
  reason?: string;
  lid?: string;
  translator: ModelCell;
  reviewer?: Cell;
}

interface Done {
  readonly states: State[];
  readonly verdict: Judged;
}

/** One batch's course, as the record keeps it. */
export interface BatchRecord {
  readonly group: 'first-pass' | 'retried';
  readonly keys: readonly string[];
  readonly verdict: Verdict;
  readonly corrective: readonly string[];
  readonly retried: readonly string[];
}

/** One language's re-review. */
export interface Rereviewed {
  readonly tag: string;
  readonly groups: { readonly firstPass: readonly string[]; readonly retried: readonly string[] };
  readonly translatorVerdict: { readonly verdict?: Verdict; readonly why: string };
  /** The latest batch's verdict, without step 5's translator's: the lower of the re-review batches holding a key of step 5's last batch. */
  readonly lastBatch: Verdict;
  /** The language's verdict, step 5's rule: the lower of `translatorVerdict` and `lastBatch`. */
  readonly verdict: Verdict;
  /** The lower of `translatorVerdict` and every re-review batch's verdict, recorded beside `verdict`. */
  readonly strictest: Verdict;
  readonly batches: readonly BatchRecord[];
  /** The record `judge()` reads, from the re-reviewed entries. */
  readonly record: LanguageRecord;
  /** Step 5's record (Codex reviews among them), beside it. */
  readonly step5: LanguageRecord | undefined;
  readonly catalog: TranslationCatalog;
  readonly entries: Readonly<Record<string, Entry>>;
}

const cellOf = (c: ModelCell): ModelCell => ({ row: c.row, provider: c.provider, model: c.model });

/** The re-review of one language: every call through `spender`, language-ID through `lid` where the language is labelled. */
export async function rereview(spender: Spender, language: Step5Language, cells: RereviewCells, lid: LanguageId | undefined): Promise<Rereviewed> {
  const { tag, en } = language;
  const source: CompiledSource = compileSource(en);
  const catalog: Record<string, TranslationCatalog[string]> = { ...language.catalog };
  const check = (unit: Unit, message: string): string[] => validate(message, { key: unit.key, tag, english: unit.english, source, keep: language.keep });
  const keys = Object.keys(en).filter((k) => language.entries[k]?.kind === 'model' && catalog[k] !== undefined);
  const retriedKeys = retriedOn({ entries: { [tag]: language.entries } } as unknown as Lock, tag, RETRY_ROW);
  const firstPass = keys.filter((k) => !retriedKeys.has(k));
  const retried = keys.filter((k) => retriedKeys.has(k));
  const unitOf = (key: string): Unit => ({ key, english: en[key] as SourceCatalog[string] });
  // PD-129: no model reviews its own translation. Refused before any call when a key's re-reviewer would be step 5's translator.
  const own = keys.filter((k) => {
    const translator = language.entries[k]?.translator;
    return translator === undefined || sameModel(translator, (retriedKeys.has(k) ? cells.retry : cells.first).reviewer);
  });
  if (own.length > 0) throw new Error(`${tag}: refused before any call: ${own.length} keys would be reviewed by step 5's translator or have none (${own.slice(0, 3).join(', ')}…)`);
  const labels = lid !== undefined && labelled(tag);
  const context = () => ({ en, product: language.product, keep: language.keep, catalog });

  const literal = (s: State): { key: string; text: string } => {
    const compiled = compileTranslation({ [s.unit.key]: s.valid as string }, { locale: tag, source });
    return { key: s.unit.key, text: textOf(compiled.catalog[s.unit.key]) };
  };

  /** Up to `rounds` review calls; returns the lower of their verdicts. */
  async function review(states: State[], features: readonly string[], cell: Cell, rounds: number, role: string): Promise<Judged | undefined> {
    let verdict: Judged | undefined;
    let pending = states;
    for (let round = 1; round <= rounds && pending.length > 0; round += 1) {
      const items: ReviewItem[] = pending.map((s) => ({ ...itemOf(s.unit, s.problems.length > 0 ? s.problems.join('; ') : undefined), translation: s.current }));
      const brief = briefFor(context(), tag, { keys: items.map((i) => i.key), features });
      const reply = await spender.call('review', `${role}-${round}`, tag, cell, reviewPrompt(brief, items), items.map((i) => i.english), items);
      const answer = parseReview(reply.text);
      verdict = lower(verdict, { ...answer.verdict, cell });
      const byKey = new Map(answer.items.map((i) => [i.key, i]));
      const next: State[] = [];
      for (const state of pending) {
        state.reviewer = cell;
        const a = byKey.get(state.unit.key);
        if (a?.result === 'pass' && state.problems.length === 0) {
          state.result = state.current === state.first ? 'pass' : 'corrected';
          continue;
        }
        if (a?.result === 'corrected' && a.message !== undefined) {
          state.current = a.message;
          state.problems = check(state.unit, a.message);
          if (state.problems.length === 0) state.valid = a.message;
          state.reason = a.reason ?? 'corrected without a reason';
        } else if (a === undefined) state.reason = 'the reviewer returned no judgement';
        else state.reason = `passed, but ${state.problems.join('; ')}`;
        if (round === rounds) state.result = 'disputed';
        else next.push(state);
      }
      pending = next;
    }
    return verdict;
  }

  /** A translate call on `on`'s translator, then `rounds` reviews on its reviewer. */
  async function translateAgain(units: readonly Unit[], features: readonly string[], on: Cells, rounds: number, role: string, notes?: ReadonlyMap<string, string>): Promise<Done> {
    const items: Item[] = units.map((u) => itemOf(u, notes?.get(u.key)));
    const brief = briefFor(context(), tag, { keys: items.map((i) => i.key), features });
    const reply = await spender.call('translate', `${role}-translate`, tag, on.translator, translatePrompt(brief, items), items.map((i) => i.english), items);
    const answer = parseTranslate(reply.text);
    const byKey = new Map(answer.items.map((i) => [i.key, i.message]));
    const states: State[] = units.map((unit) => {
      const message = byKey.get(unit.key) ?? '';
      const problems = byKey.has(unit.key) ? check(unit, message) : ['the translator returned no translation'];
      return { unit, first: message, current: message, problems, translator: cellOf(on.translator), ...(problems.length === 0 ? { valid: message } : {}) };
    });
    const reviewed = await review(states, features, on.reviewer, rounds, `${role}-review`);
    return { states, verdict: lower<Judged>({ ...answer.verdict, cell: on.translator }, reviewed ?? { ...answer.verdict, cell: on.translator }) };
  }

  const fromCatalog = (key: string): State => {
    const message = messageOf(catalog[key] as TranslationCatalog[string]);
    return { unit: unitOf(key), first: message, current: message, valid: message, problems: check(unitOf(key), message), translator: cellOf(language.entries[key]?.translator as ModelCell) };
  };

  const relabel = async (byKey: Map<string, State>, pooled: readonly Passage[]): Promise<Mislabelled[]> => {
    if (!labels) return [];
    const found = await mislabelled(lid as LanguageId, tag, pooled);
    for (const { passage, label } of found) for (const key of passage.keys) (byKey.get(key) as State).lid = label;
    return found;
  };

  const final = new Map<string, State>();
  const records: BatchRecord[] = [];
  const write = (states: readonly State[]): void => {
    for (const s of states) {
      final.set(s.unit.key, s);
      if (s.valid !== undefined) catalog[s.unit.key] = s.valid;
    }
  };
  const ratio = { ratio: outputRatio(tag) };

  async function firstPassBatch(batch: Batch): Promise<void> {
    const states = batch.units.map((u) => fromCatalog(u.key));
    const byKey = new Map(states.map((s) => [s.unit.key, s]));
    let verdict = (await review(states, batch.features, cells.first.reviewer, 2, 'review')) as Judged;
    // Language-ID, as `translate`'s `languageId`: the corrective translate, then the same passages labelled again.
    const texts = (ks: readonly string[]) => ks.flatMap((k) => (byKey.get(k)?.valid === undefined ? [] : [literal(byKey.get(k) as State)]));
    const found = labels ? await mislabelled(lid as LanguageId, tag, passages(texts(states.map((s) => s.unit.key)))) : [];
    const corrective: string[] = [];
    if (found.length > 0) {
      const notes = new Map(found.flatMap(({ passage, label }) => passage.keys.map((k) => [k, correctiveNote(tag, label)] as const)));
      const again = await translateAgain(states.filter((s) => notes.has(s.unit.key)).map((s) => s.unit), batch.features, cells.first, 2, 'corrective', notes);
      corrective.push(...notes.keys());
      for (const s of again.states) if (s.valid !== undefined) byKey.set(s.unit.key, s);
      await relabel(byKey, found.map(({ passage }) => ({ keys: passage.keys, text: texts(passage.keys).map((t) => t.text).join(' ') })));
      verdict = lower(verdict, again.verdict);
    }
    // The option-C retry, as `translate`'s `retryRow`.
    const cannot = verdict.value === 'cannot';
    const failing = [...byKey.values()].filter((s) => cannot || s.result === 'disputed' || s.lid !== undefined);
    if (failing.length > 0) {
      const again = await translateAgain(failing.map((s) => s.unit), batch.features, cells.retry, 1, 'retry');
      const replaced = again.states.filter((s) => s.valid !== undefined);
      for (const s of replaced) byKey.set(s.unit.key, s);
      if (replaced.length > 0) await relabel(byKey, passages(replaced.map(literal)));
      verdict = cannot ? again.verdict : lower(verdict, again.verdict);
    }
    write([...byKey.values()]);
    records.push({ group: 'first-pass', keys: batch.units.map((u) => u.key), verdict: recordedVerdict(verdict), corrective, retried: failing.map((s) => s.unit.key) });
  }

  async function retriedBatch(batch: Batch): Promise<void> {
    const states = batch.units.map((u) => fromCatalog(u.key));
    const byKey = new Map(states.map((s) => [s.unit.key, s]));
    const verdict = (await review(states, batch.features, cells.retry.reviewer, 1, 'retried-review')) as Judged;
    await relabel(byKey, passages(states.flatMap((s) => (s.valid === undefined ? [] : [literal(s)]))));
    write(states);
    records.push({ group: 'retried', keys: batch.units.map((u) => u.key), verdict: recordedVerdict(verdict), corrective: [], retried: [] });
  }

  // The first-pass keys' batches, then the retried keys'; the verdict reads step 5's batches, not this order.
  for (const b of batches(firstPass.map(unitOf), ratio)) await firstPassBatch(b);
  for (const b of batches(retried.map(unitOf), ratio)) await retriedBatch(b);

  const entries: Record<string, Entry> = {};
  for (const key of keys) {
    const s = final.get(key) as State;
    entries[key] = {
      source: sourceHash(s.unit.english),
      value: valueHash(s.valid as string),
      kind: 'model',
      translator: cellOf(s.translator),
      ...(s.result === undefined || s.reviewer === undefined
        ? {}
        : { review: { ...cellOf(s.reviewer), result: s.result, ...(s.result === 'pass' || s.reason === undefined ? {} : { reason: s.reason }) } }),
      ...(s.lid === undefined ? {} : { lid: 'failed' }),
    };
  }
  const mine = translatorVerdict(language.recorded, cells);
  // Step 5's last batch, as `translate` cut the language's keys; the re-review batches holding any of its keys stand for it.
  const step5Last = new Set(batches(keys.map(unitOf), ratio).at(-1)?.units.map((u) => u.key));
  const lastBatch = records
    .filter((r) => r.keys.some((k) => step5Last.has(k)))
    .map((r) => r.verdict)
    .reduce<Verdict | undefined>((a, b) => lower(a, b), undefined) as Verdict;
  const verdict = lower(mine.verdict, lastBatch);
  const strictest = records.map((r) => r.verdict).reduce<Verdict | undefined>((a, b) => lower(a, b), mine.verdict) as Verdict;
  return {
    tag,
    groups: { firstPass, retried },
    translatorVerdict: mine,
    lastBatch,
    verdict,
    strictest,
    batches: records,
    record: languageRecord(tag, entries, verdict),
    step5: language.recorded,
    catalog: Object.fromEntries(Object.keys(en).flatMap((k) => (catalog[k] === undefined ? [] : [[k, catalog[k]]]))) as TranslationCatalog,
    entries,
  };
}

/** Step 5's shard that holds `tag`: the drill root's `shard-*` whose lock records it. */
export function shardOf(step5: string, tag: string): string {
  const shards = readdirSync(step5).filter((d) => d.startsWith('shard-')).map((d) => path.join(step5, d));
  const found = shards.filter((root) => existsSync(path.join(root, 'i18n/translate.lock')) && tag in readLock(path.join(root, 'i18n/translate.lock')).languages);
  if (found.length !== 1) throw new Error(`${tag} is in ${found.length} of step 5's shards, not 1`);
  return found[0] as string;
}

/** `tag` as step 5's shard `root` left it. */
export function step5Language(root: string, tag: string): Step5Language {
  const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
  const lock = readLock(path.join(root, 'i18n/translate.lock'));
  const spec = JSON.parse(read('.gco.spec.json')) as { i18n: { keep?: string[] } };
  return {
    tag,
    en: JSON.parse(read('i18n/en.json')) as SourceCatalog,
    product: read('i18n/brief.md'),
    keep: spec.i18n.keep ?? [],
    catalog: JSON.parse(read(`i18n/${tag}.json`)) as TranslationCatalog,
    entries: lock.entries[tag] ?? {},
    recorded: lock.languages[tag],
  };
}

/** The record a run writes: per language its re-review (catalog and entries left to the lock and the catalog file). */
export interface RereviewRecord {
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly goAhead: string;
  readonly cells: RereviewCells;
  readonly resumed?: readonly string[];
  readonly aborted?: string;
  readonly calls: Spender['calls'];
  readonly languages: Readonly<Record<string, Omit<Rereviewed, 'catalog' | 'entries'>>>;
}

/**
 * A `Spender.before` keeping the go-ahead `id`'s `total` across its shards: it refuses a call once this shard's ledger
 * and those of `others` (the other shards' locks, read at each call) reach it. Shards running at once may each pass
 * the check on the same reading, so the total can be overrun by at most one call per shard (PD-134).
 */
export function acrossShards(id: string, total: { readonly calls: number; readonly outputTokens: number }, others: readonly string[]): (ledger: Ledger) => void {
  return (ledger) => {
    const left = remaining(total, others.map((file) => spentIn(file, id)));
    if (ledger.calls < left.calls && ledger.outputTokens < left.outputTokens) return;
    throw new SpendStop(
      `go-ahead ${id} is spent across its shards: ${ledger.calls} calls and ${ledger.outputTokens} output tokens here, ${total.calls - left.calls} and ` +
        `${total.outputTokens - left.outputTokens} in ${others.length} other shards, of ${total.calls} calls and ${total.outputTokens} output tokens. ` +
        'What was complete is written; a further run needs a new go-ahead from the owner (--go-ahead <new id>).',
    );
  };
}

/**
 * Re-reviews `tags` in order into `out`, a product root `lid-rates.ts` reads: `i18n/en.json`, `i18n/brief.md`, each
 * language's catalog, and `i18n/translate.lock` (the spender's: the ledger, the entries and the records), with
 * `rereview.json` written after each language. A language `rereview.json` holds is skipped with no call, so a re-run
 * resumes; one stopped part way is re-reviewed from its start. A second run on `out` while one holds `translate`'s run
 * file refuses at once. A self-review in the lock after a language stops the run before that language is saved. An abort (a cap, a failed call, a
 * self-review) is written to the record, and a cap's to the ledger as `translate` writes it, before it is rethrown.
 */
export async function runRereview(
  spender: Spender,
  input: { readonly step5: string; readonly tags: readonly string[]; readonly out: string; readonly cells: RereviewCells; readonly lid: LanguageId | undefined; readonly now?: () => string },
): Promise<RereviewRecord> {
  mkdirSync(path.join(input.out, 'i18n'), { recursive: true });
  const hold = takeHold(path.join(input.out, RUN_FILE), { timeoutMs: 0 });
  try {
    return await runRereviewAlone(spender, input);
  } finally {
    hold.release();
  }
}

async function runRereviewAlone(
  spender: Spender,
  input: { readonly step5: string; readonly tags: readonly string[]; readonly out: string; readonly cells: RereviewCells; readonly lid: LanguageId | undefined; readonly now?: () => string },
): Promise<RereviewRecord> {
  const now = input.now ?? ((): string => new Date().toISOString());
  const file = path.join(input.out, 'rereview.json');
  const prior = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as RereviewRecord) : undefined;
  if (prior !== undefined && prior.goAhead !== spender.spend.goAhead) throw new Error(`${file} was written under ${prior.goAhead}, not ${spender.spend.goAhead}`);
  const startedAt = now();
  const results: Record<string, Omit<Rereviewed, 'catalog' | 'entries'>> = { ...(prior?.languages ?? {}) };
  const save = (aborted?: string): RereviewRecord => {
    const record: RereviewRecord = {
      startedAt,
      finishedAt: now(),
      goAhead: spender.spend.goAhead,
      cells: input.cells,
      ...(prior === undefined ? {} : { resumed: [...(prior.resumed ?? []), prior.startedAt] }),
      ...(aborted === undefined ? {} : { aborted }),
      calls: [...(prior?.calls ?? []), ...spender.calls],
      languages: results,
    };
    writeJson(file, record);
    return record;
  };
  try {
    for (const tag of input.tags) {
      if (tag in results) continue;
      const root = shardOf(input.step5, tag);
      for (const name of ['en.json', 'brief.md']) {
        const target = path.join(input.out, 'i18n', name);
        if (!existsSync(target)) writeFileSync(target, readFileSync(path.join(root, 'i18n', name)));
      }
      const done = await rereview(spender, step5Language(root, tag), input.cells, input.lid);
      const { catalog, entries, ...kept } = done;
      // Read back on the lock as it would be, before anything is written: a language that fails stays out of the lock
      // and the record, so a resume re-reviews it and its entries cannot fail the read-back of a later language.
      const self = selfReviews({ ...spender.lock, entries: { ...spender.lock.entries, [tag]: entries } }, true);
      if (self.length > 0) throw new Error(`${self.length} entries reviewed on their translator's model, PD-129: ${self.slice(0, 3).join(', ')}`);
      writeFileSync(path.join(input.out, 'i18n', `${tag}.json`), `${JSON.stringify(catalog, null, 2)}\n`);
      spender.lock.entries[tag] = entries;
      spender.lock.languages[tag] = done.record;
      writeLock(spender.file, spender.lock);
      results[tag] = kept;
      save();
    }
    return save();
  } catch (error) {
    if (error instanceof SpendStop) {
      ledgerOf(spender.lock, spender.spend).aborted = error.message;
      writeLock(spender.file, spender.lock);
    }
    save((error as Error).message);
    throw error;
  }
}

/**
 * `pnpm exec tsx drill/rereview.ts --step5 <step 5's drill dir> --out <product root> --go-ahead <id> --max-calls <n>
 * --max-output-tokens <n> --total <calls>,<tokens> [--spent <other shard's out dir>]… --languages <tag,…>`: the caps
 * are this shard's, with headroom; `--total` is the go-ahead's, kept across this shard and every `--spent` shard
 * (`acrossShards`), each of which must exist. Claude alone: the default row's cells route as `translate --providers
 * claude` routes them, and a run whose rows would review on the translator's own model stops before any call. Re-run
 * with the same `--out` to resume.
 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const { parseArgs } = await import('node:util');
  const { values } = parseArgs({
    options: {
      step5: { type: 'string' },
      out: { type: 'string' },
      'go-ahead': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-output-tokens': { type: 'string' },
      languages: { type: 'string' },
      total: { type: 'string' },
      spent: { type: 'string', multiple: true, default: [] },
    },
  });
  const need = (name: keyof typeof values): string => {
    const value = values[name];
    if (typeof value !== 'string' || value === '') throw new Error(`--${name} is required`);
    return value;
  };
  const out = path.resolve(need('out'));
  const [totalCalls, totalTokens] = need('total').split(',').map(Number);
  if (!Number.isInteger(totalCalls) || !Number.isInteger(totalTokens)) throw new Error(`--total is not <calls>,<tokens>: ${values.total}`);
  const others = (values.spent ?? []).map((dir) => {
    const resolved = path.resolve(dir);
    if (resolved === out || !existsSync(resolved)) throw new Error(`--spent ${dir}: not another shard's existing out dir`);
    return path.join(resolved, 'i18n/translate.lock');
  });
  const tags = need('languages').split(',').filter((t) => t !== '');
  const { llmClient } = await import('../src/translate/client.js');
  const { models } = await import('@galanov-and-co/llm');
  const { route, DEFAULT_ROW } = await import('../src/translate/route.js');
  const client = await llmClient();
  const loggedIn = (await client.loggedIn()).filter((p) => p === 'claude');
  const first = route(DEFAULT_ROW, await models(DEFAULT_ROW), loggedIn, { row: RETRY_ROW, cells: await models(RETRY_ROW) });
  const retry = route(RETRY_ROW, await models(RETRY_ROW), loggedIn, { row: DEFAULT_ROW, cells: await models(DEFAULT_ROW) });
  if (first === undefined || retry === undefined) throw new Error('claude is not logged in');
  const line = `${DEFAULT_ROW}: ${first.translator.provider} ${first.translator.model} translates, ${first.reviewer.provider} ${first.reviewer.model} reviews; retry ${RETRY_ROW}: ${retry.translator.provider} ${retry.translator.model} translates, ${retry.reviewer.provider} ${retry.reviewer.model} reviews`;
  process.stdout.write(`${line}\n`);
  for (const c of [first, retry]) if (c.translator.model === c.reviewer.model || c.translator.provider !== 'claude' || c.reviewer.provider !== 'claude') throw new Error(`not Claude cross-model: ${line}`);
  const id = need('go-ahead');
  const total = { calls: totalCalls as number, outputTokens: totalTokens as number };
  const spender = new Spender(path.join(out, 'i18n/translate.lock'), { goAhead: id, maxCalls: Number(need('max-calls')), maxOutputTokens: Number(need('max-output-tokens')) }, client, acrossShards(id, total, others));
  const lid = tags.some((t) => labelled(t)) ? await (await import('../src/translate/lid/runtime.js')).glotlid((await import('../src/translate/lid/model.js')).modelPath()) : undefined;
  try {
    const record = await runRereview(spender, { step5: path.resolve(need('step5')), tags, out, cells: { first, retry }, lid });
    process.stdout.write(`${Object.keys(record.languages).length} languages re-reviewed, ${record.calls.length} calls\n`);
  } finally {
    await lid?.close();
  }
}
