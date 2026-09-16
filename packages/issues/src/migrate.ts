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
import type { Failure } from './items.js';
import type { VerbContext } from './context.js';
import { runGraphql } from './context.js';
import { batchAlias } from './board.js';
import { buildSetIssueFieldBatch, type IssueFieldWrite } from './mutations.js';

/**
 * Writes per request. `setIssueFieldValue` is a root mutation field; they execute serially.
 *
 * Measured 2026-09-16, live: at 50, GitHub answered the first request with "Resource limits
 * for this query exceeded" after executing 24 of the 50 writes — the copy stopped in that
 * batch exactly as designed, read back the 24 that had landed, and left the other 1 295
 * unsent. At 20, the retry sent all 1 295 remaining writes and every one landed and was read
 * back (1 319 of 1 319 total, pool 4 769 → 4 692). 20 is the batch size this has been proven
 * to run at; a caller who has separately measured a repository as tolerating more can pass a
 * larger `batchSize` to `copyValues`, but the default stays at the measured-safe value.
 */
export const COPY_BATCH_SIZE = 20;

/** One issue's value for one field, as the dump recorded it and as the store reports it. */
export interface DumpRow {
  /** `repo#N` — the identity the comparison is keyed on. */
  ref: string;
  /** `owner/repo`, as the dump recorded it — what a resolved id is checked against. */
  repository?: string;
  /** The issue number, as the dump recorded it. */
  number?: number;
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
  /** Every write the store READ BACK with the value sent, in the order it was sent. */
  landed: string[];
  /** The writes never attempted, because an earlier one failed or the pool ran low. */
  unattempted: string[];
  /** Each between-batch `rateLimit` reading, so the run's real cost is visible afterwards. */
  pool: number[];
  /** Empty when every write landed. */
  message: string[];
}

/** Below this many GraphQL points left, the copy stops between batches rather than starting one. */
export const COPY_FLOOR_POINTS = 500;

/** Milliseconds between batches. 66 back-to-back requests of 20 root mutation fields each is the shape the 2026-09-16 live run proved (1 319 writes); the pause stays because the pool is shared with PAT-backed CI jobs. */
export const COPY_PAUSE_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What the payload returned for one write, reduced to the value this write set. */
function confirmedValue(payload: unknown, fieldId: string): string | undefined {
  const values = (payload as { issueFieldValues?: unknown } | null)?.issueFieldValues;
  for (const value of Array.isArray(values) ? values : []) {
    const entry = value as { optionId?: string; value?: string; field?: { id?: string } | null } | null;
    if (entry?.field?.id !== fieldId) continue;
    return entry.optionId ?? entry.value;
  }
  return undefined;
}

/** The value a write asked for, in the form the payload reports it back. */
function intendedValue(write: CopyWrite): string {
  return 'optionId' in write.value ? write.value.optionId : write.value.date;
}

/**
 * Copy values onto the issues, `batchSize` per request (defaults to `COPY_BATCH_SIZE`), stopping
 * at the first failure.
 *
 * Root mutation fields execute serially and a failure nulls only its own alias, so a batch's
 * reply says exactly which of its writes landed. A partial batch therefore still produces a
 * complete record — which is the whole point, because step 4.10 diffs against that record and
 * step 4.11 deletes the project fields on the strength of it.
 *
 * `landed` MEANS THE STORE READ IT BACK, not that the alias raised no error. Each call selects
 * its own written value out of `SetIssueFieldValuePayload.issueFieldValues` and the value is
 * compared with the one sent; a mismatch counts as not landed and stops the run exactly as a
 * refusal does. For 1 319 writes with no undo after step 4.11, "raised no error" is not a
 * strong enough claim to delete a field on.
 *
 * THE REPLY IS READ BY ALIAS, never by position. `o7` is this batch's eighth write whatever
 * order the keys arrive in, and a positional read would attribute a refusal to the wrong ref
 * the moment GitHub returned the object in another order — silently, because the counts would
 * still add up.
 *
 * Between batches it reads the shared pool and stops above `COPY_FLOOR_POINTS`, and pauses:
 * 66 back-to-back requests of 20 root mutation fields each is the shape measured live on
 * 2026-09-16 (1 319 writes, all landed), and the pool is the one PAT-backed CI jobs draw on too.
 */
export async function copyValues({
  context,
  writes,
  pauseMs = COPY_PAUSE_MS,
  floor = COPY_FLOOR_POINTS,
  batchSize = COPY_BATCH_SIZE,
}: {
  context: VerbContext;
  writes: readonly CopyWrite[];
  /** Overridden to 0 by tests; the live run uses the default. */
  pauseMs?: number;
  floor?: number;
  /** Writes per request. Defaults to the measured-safe `COPY_BATCH_SIZE` (20); lower it here for a future run rather than editing source, per the 2026-09-16 finding that 50 exceeds GitHub's limit. */
  batchSize?: number;
}): Promise<CopyReport> {
  const landed: string[] = [];
  const pool: number[] = [];
  const stopped = (start: number, failed: string[], why: string[], cause: readonly string[] = []): CopyReport => {
    const unattempted = writes.slice(start).map((write) => write.label);
    return {
      landed,
      unattempted,
      pool,
      message: [
        ...why,
        `  ${landed.length} write(s) landed and were read back; ${failed.length} did not; ${unattempted.length} were not attempted.`,
        ...(failed.length > 0 ? [`  not landed: ${failed.join(' · ')}`] : []),
        '  Re-run against the not-landed and unattempted refs ONLY. A landed write repeated after an option id',
        '  has changed writes a different value, so the landed list above is the input to the next attempt.',
        ...cause,
      ],
    };
  };

  for (let start = 0; start < writes.length; start += batchSize) {
    if (start > 0) {
      const remaining = await readPool(context);
      if (remaining !== null) pool.push(remaining);
      if (remaining !== null && remaining < floor) {
        return stopped(start, [], [
          `issues migrate: the copy stopped before write ${start + 1} of ${writes.length}: the GraphQL pool has`,
          `  ${remaining} point(s) left, below the ${floor}-point floor a copy will start a batch above.`,
        ]);
      }
      if (pauseMs > 0) await sleep(pauseMs);
    }

    const batch = writes.slice(start, start + batchSize);
    const answered = await runGraphql({ context, query: buildSetIssueFieldBatch(batch) });
    // A refused mutation usually arrives as `ok: true` with the alias nulled; a request that
    // could not be read at all arrives as `ok: false` and every alias is treated as refused.
    const data = answered.ok ? answered.data : {};
    const failed: string[] = [];
    for (const [index, write] of batch.entries()) {
      const reply = data[batchAlias(index)];
      if (reply === null || reply === undefined) {
        failed.push(write.label);
        continue;
      }
      const confirmed = confirmedValue(reply, write.fieldId);
      const intended = intendedValue(write);
      if (confirmed === undefined) failed.push(`${write.label} (the payload returned no value for this field)`);
      else if (normaliseDate(confirmed) !== normaliseDate(intended)) failed.push(`${write.label} (sent ${intended}, read back ${confirmed})`);
      else landed.push(write.label);
    }
    if (failed.length === 0) continue;

    return stopped(
      start + batch.length,
      failed,
      [`issues migrate: the copy stopped in the batch starting at write ${start + 1} of ${writes.length}.`],
      answered.cause,
    );
  }
  return { landed, unattempted: [], pool, message: [] };
}

/** One `rateLimit` read between batches — the pool the copy is spending, one point each. */
async function readPool(context: VerbContext): Promise<number | null> {
  const answered = await runGraphql({ context, query: 'query { rateLimit { remaining } }' });
  if (!answered.ok) return null;
  const remaining = (answered.data['rateLimit'] as { remaining?: unknown } | null)?.remaining;
  return typeof remaining === 'number' ? remaining : null;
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

/**
 * `groomed` is a date on both surfaces; the other two are option names.
 *
 * A BLANK IS AN UNSET FIELD, and this is not a nicety. The step 4.2 dump records "this item
 * had no Priority" as `""` — that is the shape the scan wrote and the shape `dumpValueCount`
 * and `buildCopyWrites` already read as absent — while the store reports an unset issue field
 * by returning no value node at all. Compared literally, every cell that was empty before the
 * migration is a discrepancy, and the gate can never pass on the dump it exists to check: 760
 * of them on 2026-09-16, against 1 319 values that had all landed correctly.
 */
const normalise = (field: (typeof COMPARED)[number], value: string | undefined): string | undefined => {
  const present = value === undefined || value.trim() === '' ? undefined : value;
  return field === 'groomed' ? normaliseDate(present) : present;
};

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

// ── The glue: from the step 4.2 dump to a write list ────────────────────────────────────────
//
// This is where the phase can go wrong quietly. The dump holds display values against
// `repo#N`; the mutation takes an `issueId` and an `optionId`. Nothing checks that map for
// you, and a map that is wrong by one row writes right-looking values to the wrong issues
// 1 319 times, with no undo after step 4.11. So every resolution is checked, and A SINGLE
// UNRESOLVED ROW ABORTS THE WHOLE BUILD — there is no skip, no "continue past it", and no
// partial list. A build that returns writes is a build in which every row resolved.

/** The step 4.2 dump, as it was written to the comment on `#96` and to the scratch file. */
export interface Dump {
  meta: { items: number; values: number; startedAt: string; finishedAt: string };
  rows: DumpRow[];
}

/** One issue as the live store identifies it — the right-hand side of the map being checked. */
export interface ResolvedIssue {
  id: string;
  /** `owner/repo`, compared with the dump's own record of it. */
  repository: string;
  number: number;
}

/** The live field and option ids the copy writes, by schema key. */
export interface CopyFields {
  priority: { id: string; options: Record<string, string> };
  effort: { id: string; options: Record<string, string> };
  groomed: { id: string };
}

/** Parse the dump file, refusing anything that is not the shape step 4.2 wrote. */
export function parseDump(text: string): { ok: true; dump: Dump } | Failure {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, message: ['issues migrate: the dump is not JSON.', `  ${String(error)}`] };
  }
  const dump = parsed as Partial<Dump>;
  if (!Array.isArray(dump.rows) || dump.meta === undefined) {
    return { ok: false, message: ['issues migrate: the dump carries no `meta` and `rows` — this is not the step 4.2 dump.'] };
  }
  const malformed = dump.rows.filter(
    (row) => typeof row?.ref !== 'string' || typeof row?.repository !== 'string' || typeof row?.number !== 'number',
  );
  if (malformed.length > 0) {
    return {
      ok: false,
      message: [
        `issues migrate: ${malformed.length} dump row(s) carry no \`ref\`, \`repository\` and \`number\`.`,
        '  The ref is what the write list is keyed on; a row without one cannot be checked against the store.',
      ],
    };
  }
  if (dump.rows.length !== dump.meta.items) {
    return {
      ok: false,
      message: [`issues migrate: the dump says ${dump.meta.items} item(s) and carries ${dump.rows.length} row(s). It is truncated.`],
    };
  }
  return { ok: true, dump: dump as Dump };
}

/** How many values a dump holds — the length the built write list must equal. */
export function dumpValueCount(dump: Dump): number {
  return dump.rows.reduce((total, row) => total + COMPARED.filter((field) => row[field] !== undefined && row[field] !== '').length, 0);
}

/**
 * The write list, built FROM THE DUMP — never from a fresh scan.
 *
 * A fresh scan would copy whatever the board holds now, which is not what the read-back gate
 * compares against and not what the freeze protected. The dump is the record; this turns the
 * record into writes, or refuses.
 */
export function buildCopyWrites({
  dump,
  issues,
  fields,
}: {
  dump: Dump;
  /** `repo#N` → the live issue. Built by `resolveIssueIds`, or by a fixture in a test. */
  issues: ReadonlyMap<string, ResolvedIssue>;
  fields: CopyFields;
}): { ok: true; writes: CopyWrite[] } | Failure {
  // The field ids first, and as a whole-build refusal rather than a per-row one. Found by the
  // live dry run of 2026-09-16: before step 4.8 creates the fields, `priority` and `effort`
  // failed 871 times on their empty option maps while `groomed` — which has no option map to
  // fail on — would have built 448 writes against `fieldId: undefined`.
  const missing = COMPARED.filter((field) => {
    const id = fields[field]?.id;
    return typeof id !== 'string' || id.length === 0;
  });
  if (missing.length > 0) {
    return {
      ok: false,
      message: [
        `issues migrate: the live store has no field id for ${missing.join(', ')}, so NO write list was built.`,
        '  The organization issue fields are created by plan step 4.8; this is step 4.9 and cannot run before it.',
      ],
    };
  }

  const problems: string[] = [];
  const writes: CopyWrite[] = [];

  for (const row of dump.rows) {
    const issue = issues.get(row.ref);
    if (issue === undefined) {
      problems.push(`  ${row.ref}: the dump has it, the store did not resolve it to an issue id`);
      continue;
    }
    // The map is checked, not trusted. A ref resolved to another repository's issue is the
    // failure that writes right values to wrong issues, and it is invisible in the ids alone.
    if (issue.repository !== row.repository || issue.number !== row.number) {
      problems.push(`  ${row.ref}: resolved to ${issue.repository}#${issue.number}, but the dump recorded ${row.repository}#${row.number}`);
      continue;
    }
    if (typeof issue.id !== 'string' || issue.id.length === 0) {
      problems.push(`  ${row.ref}: resolved to an empty issue id`);
      continue;
    }

    for (const field of COMPARED) {
      const value = row[field];
      if (value === undefined || value === '') continue;
      if (field === 'groomed') {
        const date = normaliseDate(value);
        if (date === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          problems.push(`  ${row.ref}: \`${value}\` is not a date this can write to ${fields.groomed.id}`);
          continue;
        }
        writes.push({ issueId: issue.id, fieldId: fields.groomed.id, value: { date }, label: `${row.ref}: Groomed = ${date}` });
        continue;
      }
      const optionId = fields[field].options[value];
      if (optionId === undefined) {
        const known = Object.keys(fields[field].options).join(', ');
        problems.push(`  ${row.ref}: \`${value}\` is not an option of the live ${field} field (it has: ${known})`);
        continue;
      }
      const name = field === 'priority' ? 'Priority' : 'Effort';
      writes.push({ issueId: issue.id, fieldId: fields[field].id, value: { optionId }, label: `${row.ref}: ${name} = ${value}` });
    }
  }

  if (problems.length > 0) {
    return {
      ok: false,
      message: [
        `issues migrate: ${problems.length} dump row(s) could not be resolved, so NO write list was built.`,
        ...problems.slice(0, 20),
        ...(problems.length > 20 ? [`  … and ${problems.length - 20} more`] : []),
        '  Nothing is skipped: a copy that quietly drops a row leaves the read-back gate to find it, and the',
        '  gate runs after the values are already half moved. Fix the resolution and build again.',
      ],
    };
  }
  return { ok: true, writes };
}

/** Issues resolved per request — the same aliasing the rationale reads use. */
export const RESOLVE_BATCH_SIZE = 50;

/**
 * Resolve every dumped ref to its live issue, in aliased batches. READ-ONLY.
 *
 * Each alias asks the issue for its own number and repository as well as its id, so the map
 * `buildCopyWrites` checks is one the store stated rather than one this code assumed.
 */
export async function resolveIssueIds({
  context,
  rows,
}: {
  context: VerbContext;
  rows: readonly DumpRow[];
}): Promise<{ ok: true; issues: Map<string, ResolvedIssue> } | Failure> {
  const issues = new Map<string, ResolvedIssue>();
  for (let start = 0; start < rows.length; start += RESOLVE_BATCH_SIZE) {
    const batch = rows.slice(start, start + RESOLVE_BATCH_SIZE);
    const selections = batch.map((row, index) => {
      const [owner = '', name = ''] = (row.repository ?? '').split('/');
      return (
        `${batchAlias(index)}: repository(owner: "${owner}", name: "${name}") ` +
        `{ issue(number: ${row.number}) { id number repository { nameWithOwner } } }`
      );
    });
    const answered = await runGraphql({ context, query: `query { ${selections.join(' ')} }` });
    if (!answered.ok) {
      return { ok: false, message: [`issues migrate: could not resolve the refs starting at ${batch[0]?.ref}.`, ...answered.message.slice(1)] };
    }
    for (const [index, row] of batch.entries()) {
      const issue = (answered.data[batchAlias(index)] as { issue?: { id?: unknown; number?: unknown; repository?: { nameWithOwner?: unknown } } | null } | null)?.issue;
      if (issue === null || issue === undefined) continue;
      if (typeof issue.id !== 'string' || typeof issue.number !== 'number' || typeof issue.repository?.nameWithOwner !== 'string') continue;
      issues.set(row.ref, { id: issue.id, number: issue.number, repository: issue.repository.nameWithOwner });
    }
  }
  return { ok: true, issues };
}

/**
 * The dry run: what the first batch would send, in full, resolved, without sending it.
 *
 * Printed so a human can check rows against the dump comment by hand before 1 319 writes go
 * out. Every write carries the ref it came from, the id it resolved to and the value id it
 * will set — the three things that have to agree and that nothing else displays together.
 */
export function dryRunLines({ writes, size = COPY_BATCH_SIZE }: { writes: readonly CopyWrite[]; size?: number }): string[] {
  const batches = Math.ceil(writes.length / size);
  return [
    `issues migrate --dry-run: ${writes.length} write(s) in ${batches} batch(es) of ${size}. NOTHING WAS SENT.`,
    `Batch 1 of ${batches}, in the order it would be sent:`,
    ...writes.slice(0, size).map((write, index) => {
      const value = 'optionId' in write.value ? `optionId=${write.value.optionId}` : `date=${write.value.date}`;
      return `  ${batchAlias(index).padEnd(4)} ${write.label.padEnd(44)} issueId=${write.issueId} fieldId=${write.fieldId} ${value}`;
    }),
    `(batches 2–${batches} are not printed; they are built the same way from the same dump)`,
  ];
}
