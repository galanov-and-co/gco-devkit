// The one-off migration machinery for plan steps 4.9 and 4.10: copying the grooming values
// onto the organization issue fields, and proving afterwards that they arrived.
//
// THIS IS PACKAGE CODE, NOT A SCRIPT, for one reason: both halves have a trap that a script
// written on the day would walk into, and a trap is only closed once if a test holds it shut.
//
// - The copy must be attributable. A batch that fails half way has written some of its writes,
//   and "the run failed" is not a usable record — the operator has to know which refs landed
//   so the next attempt is not a second write of the same value onto a field whose option ids
//   have since changed. So a failure carries the landed list and NO LATER BATCH IS SENT.
// - The read-back must not agree with itself. Comparing a fresh scan against a fresh scan
//   proves the store equals the store. The comparison is against the DUMP taken before any
//   mutation (step 4.2, 693 refs), and the dump's ref list is what is iterated.
// - And the date formats differ, or may. `IssueFieldDateValue.value` is a `String!`; the
//   project side returned `2026-08-14`. No issue in the organization carries an issue-field
//   date yet, so nobody has seen what the issue side returns, and `2026-08-14T00:00:00Z` is
//   the obvious candidate. Compared naively that is 448 false discrepancies and a stopped
//   phase, so both sides are normalised before they are compared.

import { readItemField, type FlatItem } from './board.js';
import type { VerbContext } from './context.js';
import { runGraphql } from './context.js';
import { batchAlias } from './board.js';
import { buildSetIssueFieldBatch, type IssueFieldWrite } from './mutations.js';

/** Writes per request. `setIssueFieldValue` is a root mutation field; they execute serially. */
export const COPY_BATCH_SIZE = 50;

/** One issue's value for one field, as the dump recorded it and as the store reports it. */
export interface DumpRow {
  /** `repo#N` — the identity the comparison is keyed on. */
  ref: string;
  priority?: string | undefined;
  effort?: string | undefined;
  groomed?: string | undefined;
}

/** One write the copy will make, with the ref that names it in the record. */
export interface CopyWrite extends IssueFieldWrite {
  /** `repo#N: Priority = P1` — what the operator reads back. */
  label: string;
}

export interface CopyReport {
  /** Every write whose alias came back non-null, in the order it was sent. */
  landed: string[];
  /** The writes never attempted, because an earlier one failed. */
  unattempted: string[];
  /** Empty when every write landed. */
  message: string[];
}

/**
 * Copy values onto the issues, `COPY_BATCH_SIZE` per request, stopping at the first failure.
 *
 * Root mutation fields execute serially and a failure nulls only its own alias, so a batch's
 * reply says exactly which of its writes landed. A partial batch therefore still produces a
 * complete record — which is the whole point, because step 4.10 diffs against that record and
 * step 4.11 deletes the project fields on the strength of it.
 */
export async function copyValues({
  context,
  writes,
}: {
  context: VerbContext;
  writes: readonly CopyWrite[];
}): Promise<CopyReport> {
  const landed: string[] = [];
  for (let start = 0; start < writes.length; start += COPY_BATCH_SIZE) {
    const batch = writes.slice(start, start + COPY_BATCH_SIZE);
    const answered = await runGraphql({ context, query: buildSetIssueFieldBatch(batch) });
    // A refused mutation usually arrives as `ok: true` with the alias nulled; a request that
    // could not be read at all arrives as `ok: false` and every alias is treated as refused.
    const data = answered.ok ? answered.data : {};
    const failed: string[] = [];
    for (const [index, write] of batch.entries()) {
      const reply = data[batchAlias(index)];
      if (reply === null || reply === undefined) failed.push(write.label);
      else landed.push(write.label);
    }
    if (failed.length === 0) continue;

    const unattempted = writes.slice(start + batch.length).map((write) => write.label);
    return {
      landed,
      unattempted,
      message: [
        `issues migrate: the copy stopped in the batch starting at write ${start + 1} of ${writes.length}.`,
        `  ${landed.length} write(s) landed and ${failed.length} were refused; ${unattempted.length} were not attempted.`,
        `  refused: ${failed.join(' · ')}`,
        '  Re-run against the refused and unattempted refs ONLY. A landed write repeated after an option id',
        '  has changed writes a different value, so the landed list above is the input to the next attempt.',
        ...answered.cause,
      ],
    };
  }
  return { landed, unattempted: [], message: [] };
}

/**
 * A date as `YYYY-MM-DD`, whatever shape it arrived in.
 *
 * Anything that is not a date this recognises is returned UNCHANGED rather than coerced: a
 * value the comparison cannot parse must show up as a discrepancy, never as a match.
 */
export function normaliseDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const matched = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(value.trim());
  return matched === null ? value : matched[1];
}

export type DiscrepancyKind = 'missing' | 'mismatch';

export interface Discrepancy {
  kind: DiscrepancyKind;
  ref: string;
  /** Absent on `missing`, which is about the whole row. */
  field?: 'priority' | 'effort' | 'groomed';
  expected?: string | undefined;
  found?: string | undefined;
}

const COMPARED = ['priority', 'effort', 'groomed'] as const;

/** `groomed` is a date on both surfaces; the other two are option names. */
const normalise = (field: (typeof COMPARED)[number], value: string | undefined): string | undefined =>
  field === 'groomed' ? normaliseDate(value) : value;

/**
 * The step 4.10 read-back gate: every row the DUMP recorded, found and equal in the store.
 *
 * Iteration is over `dump`, never over `live`. A comparison driven by a fresh read would only
 * ever assert that the store agrees with itself, and the one failure mode that matters here —
 * a value that did not make it across — is precisely a row present in the dump and absent, or
 * different, in the store. An extra row in `live` is not a discrepancy: the board takes new
 * items while the migration runs.
 */
export function compareToDump({ dump, live }: { dump: readonly DumpRow[]; live: readonly DumpRow[] }): Discrepancy[] {
  const found = new Map(live.map((row) => [row.ref, row]));
  const discrepancies: Discrepancy[] = [];
  for (const expected of dump) {
    const actual = found.get(expected.ref);
    if (actual === undefined) {
      discrepancies.push({ kind: 'missing', ref: expected.ref });
      continue;
    }
    for (const field of COMPARED) {
      const want = normalise(field, expected[field]);
      const got = normalise(field, actual[field]);
      if (want !== got) discrepancies.push({ kind: 'mismatch', ref: expected.ref, field, expected: want, found: got });
    }
  }
  return discrepancies;
}

/** One live item's grooming values, read off whichever surface carries them. */
export function rowFromItem({ ref, item, names }: { ref: string; item: FlatItem; names: Record<(typeof COMPARED)[number], string> }): DumpRow {
  const read = (field: (typeof COMPARED)[number]): string | undefined => {
    const value = readItemField(item, names[field]);
    return value === undefined || value === null ? undefined : String(value);
  };
  return { ref, priority: read('priority'), effort: read('effort'), groomed: read('groomed') };
}

/** The gate's readable verdict. Empty discrepancies is the only thing that clears step 4.10. */
export function readBackReport(discrepancies: readonly Discrepancy[], counted: number): string[] {
  if (discrepancies.length === 0) {
    return [`issues migrate: read-back clean — ${counted} dumped row(s) found in the store with equal values.`];
  }
  const shown = discrepancies.slice(0, 20).map((one) =>
    one.kind === 'missing'
      ? `  missing: ${one.ref} — in the dump, not found in the store`
      : `  mismatch: ${one.ref} ${one.field} — dump: ${one.expected ?? 'unset'} · store: ${one.found ?? 'unset'}`,
  );
  return [
    `issues migrate: read-back FAILED — ${discrepancies.length} discrepancy(ies) over ${counted} dumped row(s).`,
    ...shown,
    ...(discrepancies.length > shown.length ? [`  … and ${discrepancies.length - shown.length} more`] : []),
    '  Step 4.11 deletes the project fields and cannot be undone. Do not run it on this result.',
  ];
}
