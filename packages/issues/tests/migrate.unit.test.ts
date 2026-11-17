// Plan steps 4.9 and 4.10: the value copy's batcher and the read-back comparator.
//
// Both are one-off machinery the operator runs once, which is exactly why they are tested:
// the run happens under a freeze, immediately before an irreversible deletion, and a defect
// found on the day has nowhere to go. Each test here is one way the phase could be lost.

import { describe, expect, it } from 'vitest';

import { normaliseProjectItem } from '../src/board.js';
import { allowance } from '../src/budgets.js';
import { createVerbContext } from '../src/context.js';
import {
  compareToDump,
  COPY_BATCH_SIZE,
  copyValues,
  normaliseDate,
  readBackReport,
  rowFromItem,
  buildCopyWrites,
  dryRunLines,
  dumpValueCount,
  parseDump,
  resolveIssueIds,
  type CopyFields,
  type CopyWrite,
  type Dump,
  type DumpRow,
  type ResolvedIssue,
} from '../src/migrate.js';
import type { makeGh} from './helpers.js';
import { decode, makeNode, type Call } from './helpers.js';

const FIELD_NAMES = { priority: 'Priority', effort: 'Effort', groomed: 'Groomed' } as const;

/** `count` writes, aliased in order, as the copy would build them from the dump. */
function writes(count: number): CopyWrite[] {
  return Array.from({ length: count }, (_, index) => ({
    issueId: `I_${index}`,
    fieldId: 'IFSS_priority_org',
    value: { optionId: 'ifo_p1' },
    label: `gco-wiki#${index}: Priority = P1`,
  }));
}

/**
 * A double for the copy: answers the `rateLimit` poll, and answers each write alias with the
 * payload GitHub returns — `issueFieldValues`, a LIST of the value union, carrying the value
 * the write set. `refuse` nulls an alias; `corrupt` returns a DIFFERENT value than was sent,
 * which is the case a non-null alias alone cannot tell apart from success.
 */
function copyGh({
  refuse = () => false,
  corrupt = () => false,
  reverseKeys = false,
  remaining = 4_000,
}: {
  refuse?: (alias: string) => boolean;
  corrupt?: (alias: string) => boolean;
  /** Emit `data`'s keys in reverse document order — a reply a positional read misattributes. */
  reverseKeys?: boolean;
  remaining?: number | (() => number);
} = {}): { gh: ReturnType<typeof makeGh>['gh']; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    gh: ({ args }) => {
      const call = decode(args);
      calls.push(call);
      if (call.query.includes('rateLimit')) {
        const left = typeof remaining === 'function' ? remaining() : remaining;
        return Promise.resolve({ code: 0, stdout: JSON.stringify({ data: { rateLimit: { remaining: left } } }), stderr: '', spawnError: null });
      }
      const written = [...call.query.matchAll(/(o\d+): setIssueFieldValue\(input: \{ issueId: "[^"]*", issueFields: \[\{ fieldId: "([^"]*)", (singleSelectOptionId|dateValue): "([^"]*)"/g)];
      const entries: [string, unknown][] = [];
      const errors = [];
      for (const [, alias = '', fieldId = '', kind = '', value = ''] of written) {
        if (refuse(alias)) {
          entries.push([alias, null]);
          errors.push({ path: [alias], message: 'Resource not accessible by integration' });
          continue;
        }
        const stored = corrupt(alias) ? 'SOMETHING_ELSE' : value;
        const node =
          kind === 'singleSelectOptionId'
            ? { __typename: 'IssueFieldSingleSelectValue', optionId: stored, field: { id: fieldId } }
            : { __typename: 'IssueFieldDateValue', value: stored, field: { id: fieldId } };
        // The payload returns the issue's OTHER values too, so the reader must pick by field id.
        entries.push([alias, { issueFieldValues: [{ __typename: 'IssueFieldDateValue', value: '1999-01-01', field: { id: 'IFD_unrelated' } }, node] }]);
      }
      if (reverseKeys) entries.reverse();
      const data = Object.fromEntries(entries);
      return Promise.resolve({
        code: errors.length > 0 ? 1 : 0,
        stdout: JSON.stringify(errors.length > 0 ? { data, errors } : { data }),
        stderr: '',
        spawnError: null,
      });
    },
  };
}

/** Every write request the double received, ignoring the `rateLimit` polls between them. */
const mutations = (calls: readonly Call[]): Call[] => calls.filter((call) => call.query.startsWith('mutation'));

const context = (gh: ReturnType<typeof makeGh>['gh']) => createVerbContext({ gh, log: () => undefined });

describe('the value copy (plan step 4.9)', () => {
  it('batches 137 writes into seven requests, each alias carrying its own write', async () => {
    const { gh, calls } = copyGh();
    const report = await copyValues({ pauseMs: 0, context: context(gh), writes: writes(137) });
    expect(report.message).toEqual([]);
    expect(report.landed).toHaveLength(137);
    expect(mutations(calls)).toHaveLength(7);
    const sizes = mutations(calls).map((call) => [...call.query.matchAll(/setIssueFieldValue\(/g)].length);
    // 137 = 6 * COPY_BATCH_SIZE (20) + 17.
    expect(sizes).toEqual([
      COPY_BATCH_SIZE,
      COPY_BATCH_SIZE,
      COPY_BATCH_SIZE,
      COPY_BATCH_SIZE,
      COPY_BATCH_SIZE,
      COPY_BATCH_SIZE,
      17,
    ]);
    // Aliases restart per request, so the reply is read against the batch that produced it.
    expect(mutations(calls)[6]?.query).toContain('o0: setIssueFieldValue(');
    expect(mutations(calls)[6]?.query).toContain('o16: setIssueFieldValue(');
    expect(mutations(calls)[6]?.query).not.toContain('o17:');
  });

  it('stays inside its declared budget: one mutation a batch plus one pool read between batches', async () => {
    const { gh, calls } = copyGh();
    await copyValues({ pauseMs: 0, context: context(gh), writes: writes(137) });
    // 7 mutations and 6 `rateLimit` reads; the ceiling `budgets.ts` declares is 2 a batch.
    expect(calls).toHaveLength(13);
    expect(calls.length).toBeLessThanOrEqual(allowance({ verb: 'migrate', pool: 'graphql', batches: 7 }));
    // The assertion is live: one more request per batch — a per-write read — would breach it.
    expect(calls.length + 7).toBeGreaterThan(allowance({ verb: 'migrate', pool: 'graphql', batches: 7 }));
  });

  // The default is the measured-safe size; an operator with a reason to depart from it should
  // not have to edit source to do so, which is exactly the trap the 2026-09-16 run hit.
  it('takes a `batchSize` override instead of the COPY_BATCH_SIZE default', async () => {
    const { gh, calls } = copyGh();
    const report = await copyValues({ pauseMs: 0, batchSize: 5, context: context(gh), writes: writes(12) });
    expect(report.landed).toHaveLength(12);
    expect(mutations(calls)).toHaveLength(3);
    const sizes = mutations(calls).map((call) => [...call.query.matchAll(/setIssueFieldValue\(/g)].length);
    expect(sizes).toEqual([5, 5, 2]);
  });

  it('sends the writes it was given, in order, with their values', async () => {
    const { gh, calls } = copyGh();
    await copyValues({ pauseMs: 0, context: context(gh), writes: writes(2) });
    expect(calls[0]?.query).toContain('issueId: "I_0"');
    expect(calls[0]?.query).toContain('singleSelectOptionId: "ifo_p1"');
    expect(calls[0]?.query).toContain('o1: setIssueFieldValue(input: { issueId: "I_1"');
  });

  // The record, not the run, is what step 4.10 and a retry are built on. A mid-batch abort
  // that says only "it failed" forces the operator to guess which of 137 writes landed.
  it('aborts mid-batch with a loud record of what landed, and sends no later batch', async () => {
    const { gh, calls } = copyGh({ refuse: (alias) => alias === 'o10' });
    const report = await copyValues({ pauseMs: 0, context: context(gh), writes: writes(137) });
    expect(mutations(calls)).toHaveLength(1);
    // The first batch is 20 writes (COPY_BATCH_SIZE); one refusal leaves 19 landed.
    expect(report.landed).toHaveLength(19);
    expect(report.landed).toContain('gco-wiki#9: Priority = P1');
    expect(report.landed).not.toContain('gco-wiki#10: Priority = P1');
    expect(report.unattempted).toHaveLength(117);
    expect(report.message[0]).toContain('stopped in the batch starting at write 1 of 137');
    expect(report.message.join('\n')).toContain('not landed: gco-wiki#10: Priority = P1');
    expect(report.message.join('\n')).toContain('19 write(s) landed');
  });

  it('stops in the FIRST batch that carries a refusal, however many later ones would repeat it', async () => {
    const { gh, calls } = copyGh({ refuse: (alias) => alias === 'o5' });
    const report = await copyValues({ pauseMs: 0, context: context(gh), writes: writes(137) });
    // `o5` is refused in every batch it would appear in, but the first refusal ends the run.
    expect(mutations(calls)).toHaveLength(1);
    expect(report.landed).toHaveLength(19);
    expect(report.unattempted).toHaveLength(117);
  });

  // The batch reply is read by ALIAS. Replacing that with `Object.values(data)[index]` passes
  // every other fixture in this file, because a double builds `data` in document order and the
  // two reads coincide. This one emits the keys reversed — a reply GitHub is free to send and
  // a positional read attributes to the wrong ref, silently, with the counts still adding up.
  it('attributes a refusal by alias, not by the order the keys arrived in', async () => {
    const { gh } = copyGh({ refuse: (alias) => alias === 'o3', reverseKeys: true });
    const report = await copyValues({ pauseMs: 0, context: context(gh), writes: writes(10) });
    expect(report.message.join('\n')).toContain('not landed: gco-wiki#3: Priority = P1');
    expect(report.landed).toContain('gco-wiki#2: Priority = P1');
    expect(report.landed).not.toContain('gco-wiki#3: Priority = P1');
    // A positional read would have blamed `o6`, the reversed position of `o3` in a 10-write batch.
    expect(report.message.join('\n')).not.toContain('gco-wiki#6');
  });

  // A non-null alias means the request raised no error for it. It does NOT mean the store
  // holds the value — and after step 4.11 there is no way to find out.
  it('counts a write the store did not read back as not landed', async () => {
    const { gh } = copyGh({ corrupt: (alias) => alias === 'o2' });
    const report = await copyValues({ pauseMs: 0, context: context(gh), writes: writes(10) });
    // The batch is finished before it stops, so the other nine still land — what must NOT
    // happen is `o2` counting as landed because its alias came back non-null.
    expect(report.landed).toHaveLength(9);
    expect(report.landed).not.toContain('gco-wiki#2: Priority = P1');
    expect(report.message.join('\n')).toContain('gco-wiki#2: Priority = P1 (sent ifo_p1, read back SOMETHING_ELSE)');
    expect(report.unattempted).toHaveLength(0);
  });

  it('asks for the value back in the same request as the write', async () => {
    const { gh, calls } = copyGh();
    await copyValues({ pauseMs: 0, context: context(gh), writes: writes(1) });
    const [sent] = mutations(calls);
    expect(sent?.query).toContain('issueFieldValues {');
    expect(sent?.query).toContain('... on IssueFieldSingleSelectValue { optionId field { ... on IssueFieldSingleSelect { id } } }');
    expect(sent?.query).toContain('... on IssueFieldDateValue { value field { ... on IssueFieldDate { id } } }');
  });

  it('picks its own field out of a payload carrying the issue other values too', async () => {
    const { gh } = copyGh();
    const dated: CopyWrite[] = [
      { issueId: 'I_7', fieldId: 'IFD_groomed', value: { date: '2026-08-14' }, label: 'gco-wiki#7: Groomed = 2026-08-14' },
    ];
    const report = await copyValues({ pauseMs: 0, context: context(gh), writes: dated });
    // The double also returns an unrelated `IFD_unrelated` value of 1999-01-01 on every alias.
    expect(report.landed).toEqual(['gco-wiki#7: Groomed = 2026-08-14']);
  });

  it('reads the pool between batches and stops above the floor, attempting nothing below it', async () => {
    let reading = 4_000;
    const { gh, calls } = copyGh({ remaining: () => (reading -= 1_800) });
    const report = await copyValues({ pauseMs: 0, floor: 1_000, context: context(gh), writes: writes(200) });
    // Batch 1 (writes 1-20) sent; poll reads 2 200 (above the floor); batch 2 (writes 21-40)
    // sent; poll reads 400 (below the floor); stop before batch 3.
    expect(mutations(calls)).toHaveLength(2);
    expect(report.pool).toEqual([2_200, 400]);
    expect(report.landed).toHaveLength(40);
    expect(report.unattempted).toHaveLength(160);
    expect(report.message[0]).toContain('stopped before write 41 of 200');
    expect(report.message.join('\n')).toContain('400 point(s) left, below the 1000-point floor');
  });

  it('polls once per batch boundary and not before the first batch', async () => {
    const { gh, calls } = copyGh();
    await copyValues({ pauseMs: 0, context: context(gh), writes: writes(137) });
    // 137 writes at COPY_BATCH_SIZE (20) is 7 batches, so 6 boundaries between them.
    expect(calls.filter((call) => call.query.includes('rateLimit'))).toHaveLength(6);
    expect(calls[0]?.query.startsWith('mutation')).toBe(true);
  });

  it('paces the batches, and the pause is the only thing that takes time', async () => {
    const { gh } = copyGh();
    const started = Date.now();
    await copyValues({ pauseMs: 30, context: context(gh), writes: writes(137) });
    // 7 batches means 6 pauses of 30ms; allow a little slack below the 180ms minimum.
    expect(Date.now() - started).toBeGreaterThanOrEqual(175);
  });

  it('treats a request that could not be read at all as a whole refused batch', async () => {
    const calls: Call[] = [];
    const report = await copyValues({
      pauseMs: 0,
      context: context(({ args }) => {
        calls.push(decode(args));
        return Promise.resolve({ code: 1, stdout: '', stderr: 'gh: connection reset', spawnError: null });
      }),
      writes: writes(60),
    });
    expect(calls).toHaveLength(1);
    expect(report.landed).toEqual([]);
    // The first batch is 20 writes (COPY_BATCH_SIZE); an unreadable reply refuses all of them.
    expect(report.unattempted).toHaveLength(40);
    expect(report.message.join('\n')).toContain('20 did not');
  });
});

describe('the read-back gate (plan step 4.10)', () => {
  const dump: DumpRow[] = [
    { ref: 'gco-wiki#1', priority: 'P1', effort: 'M', groomed: '2026-08-14' },
    { ref: 'gco-wiki#2', priority: 'P2', effort: 'S', groomed: '2026-08-15' },
    { ref: 'gco-wiki#3' },
  ];

  it('passes when every dumped row is found with equal values', () => {
    expect(compareToDump({ dump, live: dump })).toEqual([]);
    expect(readBackReport([], dump.length)[0]).toContain('read-back clean — 3 dumped row(s)');
  });

  // The dump this gate exists to check writes an empty cell as `""`, not as an absent key —
  // that is what the step 4.2 scan produced for all 693 rows, and what `dumpValueCount` and
  // `buildCopyWrites` already read as "no value to copy". The store reports an unset issue
  // field by returning no value node at all. Compared literally the two disagree on every
  // empty cell, and the gate fails on rows that were never migrated because there was nothing
  // to migrate: 760 such findings on 2026-09-16 against 1 319 values that had all landed.
  it('reads the dump’s blank cell and the store’s unset field as the same nothing', () => {
    const blanks: DumpRow[] = [{ ref: 'gco-wiki#3', priority: '', effort: '', groomed: '' }];
    expect(compareToDump({ dump: blanks, live: [{ ref: 'gco-wiki#3' }] })).toEqual([]);
    expect(compareToDump({ dump: blanks, live: [{ ref: 'gco-wiki#3', priority: '', effort: '', groomed: '' }] })).toEqual([]);
  });

  it('still reports a value the store carries where the dump recorded none', () => {
    expect(compareToDump({ dump: [{ ref: 'gco-wiki#3', priority: '' }], live: [{ ref: 'gco-wiki#3', priority: 'P1' }] })).toEqual([
      { kind: 'mismatch', ref: 'gco-wiki#3', field: 'priority', expected: undefined, found: 'P1' },
    ]);
  });

  it('catches a one-item mismatch and names both sides', () => {
    const live = dump.map((row) => (row.ref === 'gco-wiki#2' ? { ...row, effort: 'L' } : row));
    const found = compareToDump({ dump, live });
    expect(found).toEqual([{ kind: 'mismatch', ref: 'gco-wiki#2', field: 'effort', expected: 'S', found: 'L' }]);
    expect(readBackReport(found, dump.length).join('\n')).toContain('mismatch: gco-wiki#2 effort — dump: S · store: L');
  });

  it('catches a value that did not arrive at all, which reads as unset', () => {
    const live = dump.map((row) => (row.ref === 'gco-wiki#1' ? { ...row, groomed: undefined } : row));
    expect(compareToDump({ dump, live })).toEqual([
      { kind: 'mismatch', ref: 'gco-wiki#1', field: 'groomed', expected: '2026-08-14', found: undefined },
    ]);
  });

  it('catches a ref the store no longer has', () => {
    const live = dump.filter((row) => row.ref !== 'gco-wiki#2');
    const found = compareToDump({ dump, live });
    expect(found).toEqual([{ kind: 'missing', ref: 'gco-wiki#2' }]);
    expect(readBackReport(found, dump.length).join('\n')).toContain('missing: gco-wiki#2');
  });

  // `IssueFieldDateValue.value` is a `String!` and no issue in the organization carries one,
  // so the issue side's date format is unseen. If it is an instant where the project side was
  // a plain date, a naive comparator reports every groomed row as a discrepancy and stops the
  // phase on 448 false positives.
  it('compares a date in the other format equal', () => {
    const live = dump.map((row) => (row.groomed === undefined ? row : { ...row, groomed: `${row.groomed}T00:00:00Z` }));
    expect(compareToDump({ dump, live })).toEqual([]);
    expect(normaliseDate('2026-08-14T00:00:00Z')).toBe('2026-08-14');
    expect(normaliseDate('2026-08-14 00:00:00')).toBe('2026-08-14');
    expect(normaliseDate('2026-08-14')).toBe('2026-08-14');
    expect(normaliseDate(undefined)).toBeUndefined();
  });

  it('does not coerce a value it cannot parse into a match', () => {
    expect(normaliseDate('last Tuesday')).toBe('last Tuesday');
    expect(compareToDump({ dump, live: [{ ...dump[0]!, groomed: 'last Tuesday' }, ...dump.slice(1)] })).toEqual([
      { kind: 'mismatch', ref: 'gco-wiki#1', field: 'groomed', expected: '2026-08-14', found: 'last Tuesday' },
    ]);
  });

  it('is driven by the dump, so an item added since is not a discrepancy', () => {
    const live = [...dump, { ref: 'gco-wiki#99', priority: 'P0' }];
    expect(compareToDump({ dump, live })).toEqual([]);
  });

  // The whole point of comparing against the dump: a fresh read compared with a fresh read
  // agrees with itself whatever the store lost.
  it('a store that lost every value still passes against itself and fails against the dump', () => {
    const emptied = dump.map((row) => ({ ref: row.ref }));
    expect(compareToDump({ dump: emptied, live: emptied })).toEqual([]);
    expect(compareToDump({ dump, live: emptied })).toHaveLength(6);
    expect(readBackReport(compareToDump({ dump, live: emptied }), dump.length).join('\n')).toContain(
      'Step 4.11 deletes the project fields and cannot be undone',
    );
  });

  it('reads a live row off whichever surface carries the values', () => {
    const item = normaliseProjectItem(makeNode({ fields: { Priority: 'P1', Effort: 'M', Groomed: '2026-08-14' } }));
    expect(rowFromItem({ ref: 'gco-portfolio#3', item, names: FIELD_NAMES })).toEqual({
      ref: 'gco-portfolio#3',
      priority: 'P1',
      effort: 'M',
      groomed: '2026-08-14',
    });
  });

  it('caps the printed discrepancies and says how many more there are', () => {
    const many = Array.from({ length: 25 }, (_, index) => ({ ref: `gco-wiki#${index}`, priority: 'P0' }));
    const report = readBackReport(compareToDump({ dump: many, live: [] }), many.length);
    expect(report.filter((line) => line.includes('missing:'))).toHaveLength(20);
    expect(report.join('\n')).toContain('… and 5 more');
  });
});

describe('building the write list from the dump (the ref → id map)', () => {
  const FIELDS: CopyFields = {
    priority: { id: 'IFSS_priority_org', options: { P0: 'ifo_p0', P1: 'ifo_p1', P2: 'ifo_p2', P3: 'ifo_p3' } },
    effort: { id: 'IFSS_effort_org', options: { XS: 'ifo_xs', S: 'ifo_s', M: 'ifo_m', L: 'ifo_l' } },
    groomed: { id: 'IFD_groomed' },
  };

  function dumpOf(rows: DumpRow[]): Dump {
    return { meta: { items: rows.length, values: 0, startedAt: 'A', finishedAt: 'B' }, rows };
  }

  const ROWS: DumpRow[] = [
    { ref: 'gco-wiki#1', repository: 'galanov-and-co/gco-wiki', number: 1, priority: 'P1', effort: 'M', groomed: '2026-08-14' },
    { ref: 'gco-devkit#2', repository: 'galanov-and-co/gco-devkit', number: 2, priority: 'P0' },
    { ref: 'gco-wiki#3', repository: 'galanov-and-co/gco-wiki', number: 3 },
  ];

  const resolved = (overrides: Record<string, Partial<ResolvedIssue>> = {}): Map<string, ResolvedIssue> =>
    new Map(
      ROWS.map((row) => [
        row.ref,
        { id: `I_${row.ref}`, repository: row.repository!, number: row.number!, ...(overrides[row.ref] ?? {}) },
      ]),
    );

  it('builds one write per dumped value, with the resolved ids', () => {
    const built = buildCopyWrites({ dump: dumpOf(ROWS), issues: resolved(), fields: FIELDS });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.writes).toHaveLength(4);
    expect(built.writes[0]).toEqual({
      issueId: 'I_gco-wiki#1',
      fieldId: 'IFSS_priority_org',
      value: { optionId: 'ifo_p1' },
      label: 'gco-wiki#1: Priority = P1',
    });
    expect(built.writes[2]).toEqual({
      issueId: 'I_gco-wiki#1',
      fieldId: 'IFD_groomed',
      value: { date: '2026-08-14' },
      label: 'gco-wiki#1: Groomed = 2026-08-14',
    });
    expect(built.writes.map((write) => write.label)).not.toContain('gco-wiki#3');
  });

  // The failure the reviewer named: right values, wrong issues, 1 319 times. The ids alone
  // cannot show it, so the resolution states the repository and number back and they are
  // checked against what the dump recorded.
  it('catches a ref resolved to another repository, and builds nothing', () => {
    const built = buildCopyWrites({
      dump: dumpOf(ROWS),
      issues: resolved({ 'gco-wiki#1': { repository: 'galanov-and-co/gco-devkit' } }),
      fields: FIELDS,
    });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message.join('\n')).toContain('gco-wiki#1: resolved to galanov-and-co/gco-devkit#1, but the dump recorded galanov-and-co/gco-wiki#1');
    expect(built.message[0]).toContain('NO write list was built');
  });

  it('catches a ref resolved to another number in the right repository', () => {
    const built = buildCopyWrites({ dump: dumpOf(ROWS), issues: resolved({ 'gco-wiki#1': { number: 11 } }), fields: FIELDS });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message.join('\n')).toContain('resolved to galanov-and-co/gco-wiki#11');
  });

  it('aborts on an unresolvable ref rather than skipping the row', () => {
    const issues = resolved();
    issues.delete('gco-devkit#2');
    const built = buildCopyWrites({ dump: dumpOf(ROWS), issues, fields: FIELDS });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message.join('\n')).toContain('gco-devkit#2: the dump has it, the store did not resolve it');
  });

  it('aborts on a value with no matching option, naming the options there are', () => {
    const rows = [{ ...ROWS[0]!, effort: 'XXL' }, ...ROWS.slice(1)];
    const built = buildCopyWrites({ dump: dumpOf(rows), issues: resolved(), fields: FIELDS });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message.join('\n')).toContain('`XXL` is not an option of the live effort field (it has: XS, S, M, L)');
  });

  it('aborts on a groomed value that is not a date', () => {
    const rows = [{ ...ROWS[0]!, groomed: 'last Tuesday' }, ...ROWS.slice(1)];
    const built = buildCopyWrites({ dump: dumpOf(rows), issues: resolved(), fields: FIELDS });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message.join('\n')).toContain('`last Tuesday` is not a date');
  });

  it('aborts on an empty issue id', () => {
    const built = buildCopyWrites({ dump: dumpOf(ROWS), issues: resolved({ 'gco-wiki#1': { id: '' } }), fields: FIELDS });
    expect(built.ok).toBe(false);
  });

  it('refuses a dump that is not the step 4.2 shape', () => {
    expect(parseDump('nonsense').ok).toBe(false);
    expect(parseDump('{"rows": []}').ok).toBe(false);
    const truncated = JSON.stringify({ meta: { items: 5, values: 0 }, rows: [{ ref: 'a#1', repository: 'o/a', number: 1 }] });
    const refused = parseDump(truncated);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.message[0]).toContain('says 5 item(s) and carries 1 row(s). It is truncated.');
  });

  it('refuses a dump row carrying no repository, which is what the map is checked against', () => {
    const refused = parseDump(JSON.stringify({ meta: { items: 1, values: 0 }, rows: [{ ref: 'a#1', priority: 'P0' }] }));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.message[0]).toContain('carry no `ref`, `repository` and `number`');
  });

  // The count is the arithmetic check on the whole build: the dump says how many values it
  // holds and the list must be exactly that long. A silently dropped row shows up here.
  it('builds exactly as many writes as the dump holds values', () => {
    const dump = dumpOf(ROWS);
    expect(dumpValueCount(dump)).toBe(4);
    const built = buildCopyWrites({ dump, issues: resolved(), fields: FIELDS });
    expect(built.ok && built.writes.length).toBe(dumpValueCount(dump));
  });

  it('resolves refs in aliased batches, asking each issue to state its own repository', async () => {
    const calls: Call[] = [];
    const rows: DumpRow[] = Array.from({ length: 120 }, (_, index) => ({
      ref: `gco-wiki#${index}`,
      repository: 'galanov-and-co/gco-wiki',
      number: index,
    }));
    const resolvedIds = await resolveIssueIds({
      context: context(({ args }) => {
        const call = decode(args);
        calls.push(call);
        const data: Record<string, unknown> = {};
        for (const match of call.query.matchAll(/(o\d+): repository\(owner: "([\w-]+)", name: "([\w-]+)"\) \{ issue\(number: (\d+)\)/g)) {
          const [, alias = '', owner = '', repo = '', number = ''] = match;
          data[alias] = { issue: { id: `I_${repo}_${number}`, number: Number(number), repository: { nameWithOwner: `${owner}/${repo}` } } };
        }
        return Promise.resolve({ code: 0, stdout: JSON.stringify({ data }), stderr: '', spawnError: null });
      }),
      rows,
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.query).toContain('o0: repository(owner: "galanov-and-co", name: "gco-wiki") { issue(number: 0) { id number repository { nameWithOwner } } }');
    expect(resolvedIds.ok && resolvedIds.issues.size).toBe(120);
    expect(resolvedIds.ok && resolvedIds.issues.get('gco-wiki#7')).toEqual({
      id: 'I_gco-wiki_7',
      number: 7,
      repository: 'galanov-and-co/gco-wiki',
    });
  });

  it('prints a dry run of batch one carrying ref, issue id and value id together', () => {
    const built = buildCopyWrites({ dump: dumpOf(ROWS), issues: resolved(), fields: FIELDS });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const lines = dryRunLines({ writes: built.writes, size: 2 });
    expect(lines[0]).toContain('4 write(s) in 2 batch(es) of 2. NOTHING WAS SENT.');
    expect(lines[2]).toContain('o0');
    expect(lines[2]).toContain('gco-wiki#1: Priority = P1');
    expect(lines[2]).toContain('issueId=I_gco-wiki#1');
    expect(lines[2]).toContain('fieldId=IFSS_priority_org');
    expect(lines[2]).toContain('optionId=ifo_p1');
    expect(lines).toHaveLength(5);
  });
});

describe('the field ids the write list needs', () => {
  const ROWS: DumpRow[] = [
    { ref: 'gco-wiki#1', repository: 'galanov-and-co/gco-wiki', number: 1, priority: 'P1', groomed: '2026-08-14' },
  ];
  const dump: Dump = { meta: { items: 1, values: 2, startedAt: 'A', finishedAt: 'B' }, rows: ROWS };
  const issues = new Map([['gco-wiki#1', { id: 'I_1', repository: 'galanov-and-co/gco-wiki', number: 1 }]]);

  // Found by the live dry run: `groomed` has no option map to fail on, so a missing field id
  // sailed past the per-row checks and would have built 448 writes against `fieldId: undefined`.
  it('refuses the whole build when a field does not exist yet, including the date field', () => {
    const built = buildCopyWrites({
      dump,
      issues,
      fields: { priority: { id: '', options: {} }, effort: { id: '', options: {} }, groomed: { id: '' } },
    });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message[0]).toContain('no field id for priority, effort, groomed');
    expect(built.message.join('\n')).toContain('created by plan step 4.8');
  });

  it('refuses when only the date field is missing, which no option check would catch', () => {
    const built = buildCopyWrites({
      dump,
      issues,
      fields: {
        priority: { id: 'IFSS_p', options: { P1: 'ifo_p1' } },
        effort: { id: 'IFSS_e', options: {} },
        groomed: { id: '' },
      },
    });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message[0]).toContain('no field id for groomed');
  });
});
