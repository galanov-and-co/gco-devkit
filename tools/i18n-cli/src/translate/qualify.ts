/**
 * The qualification signals (decisions.md PD-15): a language's record recomputed from its lockfile
 * entries after every write, so the lockfile's signals always describe the translations it records. Keys assessed
 * are the model-written ones; a key fails when language-ID still mislabels its passage (`lid: failed`) or its review
 * is disputed; each signal names the cell behind it, the translator's for language-ID (it wrote the text) and the
 * reviewer's for disputes (it judged it), the cell behind most of that signal's keys. A batch's verdict is the lower
 * of translator's and reviewer's (`lower`), a run's the lowest of its batches', and the one on record after a run
 * `verdictAfter`'s. The threshold is `check`'s, `overThreshold`.
 */
import { overThreshold } from '../check/qualify.js';
import type { Entry, LanguageRecord, ModelCell } from '../lock/format.js';
import { omit } from '../omit.js';
import type { Verdict } from './client.js';
import { labelled } from './lid/index.js';
import { unread } from './review.js';

export { overThreshold };

/** A verdict with the cell that returned it. */
export interface Judged extends Verdict {
  readonly cell: ModelCell;
}

const RANK: Readonly<Record<Verdict['value'], number>> = { cannot: 0, usable: 1, native: 2 };

/**
 * The lower verdict wins (decisions.md PD-15); on a tie, the earlier, but an unread answer (`unread`) never yields to a
 * readable one of the same value, so a verdict no model gave stays seen.
 */
export const lower = <T extends Verdict>(a: T | undefined, b: T): T =>
  a === undefined || RANK[b.value] < RANK[a.value] || (RANK[b.value] === RANK[a.value] && unread(b) && !unread(a)) ? b : a;

const cellOf = (cell: ModelCell): ModelCell => ({ row: cell.row, provider: cell.provider, model: cell.model });

/** The cell behind most of `cells`; on a tie, the first met. */
function mostCommon(cells: readonly ModelCell[]): ModelCell | undefined {
  const counts = new Map<string, { cell: ModelCell; n: number }>();
  for (const cell of cells) {
    const id = `${cell.row}\u0000${cell.provider}\u0000${cell.model}`;
    const seen = counts.get(id) ?? { cell: cellOf(cell), n: 0 };
    seen.n += 1;
    counts.set(id, seen);
  }
  let best: { cell: ModelCell; n: number } | undefined;
  for (const entry of counts.values()) if (best === undefined || entry.n > best.n) best = entry;
  return best?.cell;
}

/** The cell behind a signal: that of most of its failing keys, else of most keys assessed. */
const signalCell = (failing: readonly ModelCell[], all: readonly ModelCell[]): ModelCell | undefined => mostCommon(failing.length > 0 ? failing : all);

/** A verdict as the lockfile records it, with the cell that gave it. */
export type Recorded = NonNullable<LanguageRecord['verdict']>;

/**
 * The verdict on record after a run: the run's (`run`) when the run translated every key a model writes in the
 * language as its own work (`whole`, plan.ts); otherwise the lower of the one on record before it (`before`) and the
 * run's, the one before on a tie unless the run's is unread. A run of part of the language can lower the verdict,
 * never raise it. A run that gives no verdict leaves the one before.
 */
export function verdictAfter(before: Recorded | undefined, run: Recorded | undefined, whole: boolean): Recorded | undefined {
  if (run === undefined) return before;
  return whole ? run : lower(before, run);
}

/**
 * `tag`'s record from its lockfile entries and the verdict on record (`verdict`).
 * Language-ID is a signal only on languages it labels (Tiers 2–3, `lid: on`).
 */
export function languageRecord(tag: string, entries: Readonly<Record<string, Entry>>, verdict: LanguageRecord['verdict']): LanguageRecord {
  const assessed = Object.values(entries).filter((e) => e.kind === 'model');
  const translators = assessed.flatMap((e) => (e.translator === undefined ? [] : [e.translator]));
  const reviewers = assessed.flatMap((e) => (e.review === undefined ? [] : [e.review]));
  const mislabelled = assessed.filter((e) => e['lid'] === 'failed');
  const disputed = assessed.filter((e) => e.review?.result === 'disputed');
  const failing = assessed.filter((e) => e['lid'] === 'failed' || e.review?.result === 'disputed').length;
  const lidCell = labelled(tag) ? signalCell(mislabelled.flatMap((e) => (e.translator === undefined ? [] : [e.translator])), translators) : undefined;
  const disputedCell = signalCell(disputed.flatMap((e) => (e.review === undefined ? [] : [e.review])), reviewers);
  return {
    keys: assessed.length,
    failing,
    ...(lidCell === undefined ? {} : { lid: { ...lidCell, failed: mislabelled.length } }),
    ...(disputedCell === undefined ? {} : { disputed: { ...disputedCell, count: disputed.length } }),
    ...(verdict === undefined ? {} : { verdict }),
  };
}

/**
 * `previous` recomputed from `entries` and `verdict`. It gives the fields this version does not know; its `lid` and
 * `disputed` blocks count entries, so one the entries left do not give is not carried.
 */
export function recomputed(
  tag: string,
  entries: Readonly<Record<string, Entry>>,
  { previous, verdict }: { readonly previous: LanguageRecord | undefined; readonly verdict: LanguageRecord['verdict'] },
): LanguageRecord {
  const kept = omit<Partial<LanguageRecord>, 'lid' | 'disputed'>(previous ?? {}, 'lid', 'disputed');
  return { ...kept, ...languageRecord(tag, entries, verdict) };
}

/** A judged verdict as the lockfile records it. */
export const recordedVerdict = (judged: Judged): Recorded => ({
  ...cellOf(judged.cell),
  value: judged.value,
  ...(judged.reason === undefined ? {} : { reason: judged.reason }),
});
