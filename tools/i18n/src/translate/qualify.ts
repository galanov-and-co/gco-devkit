/**
 * The qualification signals (design §4.4; decisions.md PD-15): a language's record recomputed from its lockfile
 * entries after every write, so the lockfile's signals always describe the translations it records. Keys assessed
 * are the model-written ones; a key fails when language-ID still mislabels its passage (`lid: failed`) or its review
 * is disputed; each signal names the cell behind it, the translator's for language-ID (it wrote the text) and the
 * reviewer's for disputes (it judged it), the cell behind most of that signal's keys. The verdict is the latest
 * batch's, the lower of translator's and reviewer's (`lower`). The threshold is `check`'s, `overThreshold`.
 */
import { overThreshold } from '../check/qualify.js';
import type { Entry, LanguageRecord, ModelCell } from '../lock/format.js';
import type { Verdict } from './client.js';
import { labelled } from './lid/index.js';

export { overThreshold };

/** A verdict with the cell that returned it. */
export interface Judged extends Verdict {
  readonly cell: ModelCell;
}

const RANK: Readonly<Record<Verdict['value'], number>> = { cannot: 0, usable: 1, native: 2 };

/** The lower verdict wins (decisions.md PD-15); on a tie, the earlier. */
export const lower = <T extends Verdict>(a: T | undefined, b: T): T => (a === undefined || RANK[b.value] < RANK[a.value] ? b : a);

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

/**
 * `tag`'s record from its lockfile entries and its latest batch verdict (`verdict`, else the previous record's).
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

/** A judged verdict as the lockfile records it. */
export const recordedVerdict = (judged: Judged): NonNullable<LanguageRecord['verdict']> => ({
  ...cellOf(judged.cell),
  value: judged.value,
  ...(judged.reason === undefined ? {} : { reason: judged.reason }),
});

// quality-check: both
/** A cell's identity in the quality checks' per-cell entries: (row, provider, model), as the lockfile records it. */
export const cellKey = (cell: ModelCell): string => `${cell.row}\u0000${cell.provider}\u0000${cell.model}`;

// quality-check: both
/** A quality check's totals for one translator cell, accumulated across runs and never deleted. */
export type CellTotals = ModelCell & Readonly<Record<string, number | string>>;

// quality-check: both
/** `list` with `add` summed into `cell`'s entry, which is appended when absent; the other entries are left as they are. */
export function addToCell(list: readonly CellTotals[], cell: ModelCell, add: Readonly<Record<string, number>>): CellTotals[] {
  const out = [...list];
  const at = out.findIndex((entry) => cellKey(entry) === cellKey(cell));
  const entry: Record<string, number | string> = { ...cellOf(cell), ...(at < 0 ? {} : out[at]) };
  for (const [field, n] of Object.entries(add)) entry[field] = (typeof entry[field] === 'number' ? entry[field] : 0) + n;
  if (at < 0) out.push(entry as CellTotals);
  else out[at] = entry as CellTotals;
  return out;
}

// quality-check: both
/**
 * The entries of `list` that count: those of every cell that produced at least one of the language's current model
 * translations, read from each entry's translator (a key an option-C retry wrote counts toward the retry's cell).
 */
export function countingCells(list: readonly CellTotals[], entries: Readonly<Record<string, Entry>>): CellTotals[] {
  const current = new Set(Object.values(entries).flatMap((e) => (e.kind === 'model' && e.translator !== undefined ? [cellKey(e.translator)] : [])));
  return list.filter((entry) => current.has(cellKey(entry)));
}
