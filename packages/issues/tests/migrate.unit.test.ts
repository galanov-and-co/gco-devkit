// Plan steps 4.9 and 4.10: the value copy's batcher and the read-back comparator.
//
// Both are one-off machinery the operator runs once, which is exactly why they are tested:
// the run happens under a freeze, immediately before an irreversible deletion, and a defect
// found on the day has nowhere to go. Each test here is one way the phase could be lost.

import { describe, expect, it } from 'vitest';

import { normaliseProjectItem } from '../src/board.js';
import { createVerbContext } from '../src/context.js';
import {
  compareToDump,
  COPY_BATCH_SIZE,
  copyValues,
  normaliseDate,
  readBackReport,
  rowFromItem,
  type CopyWrite,
  type DumpRow,
} from '../src/migrate.js';
import { decode, makeGh, makeNode, type Call } from './helpers.js';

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

/** A double that answers every alias, optionally nulling the ones a predicate names. */
function copyGh(refuse: (alias: string) => boolean = () => false): { gh: ReturnType<typeof makeGh>['gh']; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    gh: async ({ args }) => {
      const call = decode(args);
      calls.push(call);
      const aliases = [...call.query.matchAll(/(o\d+): setIssueFieldValue\(/g)].map(([, alias = '']) => alias);
      const data: Record<string, unknown> = {};
      const errors = [];
      for (const alias of aliases) {
        if (refuse(alias)) {
          data[alias] = null;
          errors.push({ path: [alias], message: 'Resource not accessible by integration' });
        } else data[alias] = { clientMutationId: null };
      }
      return {
        code: errors.length > 0 ? 1 : 0,
        stdout: JSON.stringify(errors.length > 0 ? { data, errors } : { data }),
        stderr: '',
        spawnError: null,
      };
    },
  };
}

const context = (gh: ReturnType<typeof makeGh>['gh']) => createVerbContext({ gh, log: () => undefined });

describe('the value copy (plan step 4.9)', () => {
  it('batches 137 writes into three requests, each alias carrying its own write', async () => {
    const { gh, calls } = copyGh();
    const report = await copyValues({ context: context(gh), writes: writes(137) });
    expect(report.message).toEqual([]);
    expect(report.landed).toHaveLength(137);
    expect(calls).toHaveLength(3);
    const sizes = calls.map((call) => [...call.query.matchAll(/setIssueFieldValue\(/g)].length);
    expect(sizes).toEqual([COPY_BATCH_SIZE, COPY_BATCH_SIZE, 37]);
    // Aliases restart per request, so the reply is read against the batch that produced it.
    expect(calls[2]?.query).toContain('o0: setIssueFieldValue(');
    expect(calls[2]?.query).toContain('o36: setIssueFieldValue(');
    expect(calls[2]?.query).not.toContain('o37:');
  });

  it('sends the writes it was given, in order, with their values', async () => {
    const { gh, calls } = copyGh();
    await copyValues({ context: context(gh), writes: writes(2) });
    expect(calls[0]?.query).toContain('issueId: "I_0"');
    expect(calls[0]?.query).toContain('singleSelectOptionId: "ifo_p1"');
    expect(calls[0]?.query).toContain('o1: setIssueFieldValue(input: { issueId: "I_1"');
  });

  // The record, not the run, is what step 4.10 and a retry are built on. A mid-batch abort
  // that says only "it failed" forces the operator to guess which of 137 writes landed.
  it('aborts mid-batch with a loud record of what landed, and sends no later batch', async () => {
    const { gh, calls } = copyGh((alias) => alias === 'o30');
    const report = await copyValues({ context: context(gh), writes: writes(137) });
    expect(calls).toHaveLength(1);
    expect(report.landed).toHaveLength(49);
    expect(report.landed).toContain('gco-wiki#29: Priority = P1');
    expect(report.landed).not.toContain('gco-wiki#30: Priority = P1');
    expect(report.unattempted).toHaveLength(87);
    expect(report.message[0]).toContain('stopped in the batch starting at write 1 of 137');
    expect(report.message.join('\n')).toContain('refused: gco-wiki#30: Priority = P1');
    expect(report.message.join('\n')).toContain('49 write(s) landed');
  });

  it('stops at the second batch, keeping the first batch in the landed list', async () => {
    const { gh, calls } = copyGh((alias) => alias === 'o5');
    const report = await copyValues({ context: context(gh), writes: writes(137) });
    // `o5` is refused in BOTH batches, but the first refusal ends the run.
    expect(calls).toHaveLength(1);
    expect(report.landed).toHaveLength(49);
    expect(report.unattempted).toHaveLength(87);
  });

  it('treats a request that could not be read at all as a whole refused batch', async () => {
    const calls: Call[] = [];
    const report = await copyValues({
      context: context(async ({ args }) => {
        calls.push(decode(args));
        return { code: 1, stdout: '', stderr: 'gh: connection reset', spawnError: null };
      }),
      writes: writes(60),
    });
    expect(calls).toHaveLength(1);
    expect(report.landed).toEqual([]);
    expect(report.unattempted).toHaveLength(10);
    expect(report.message.join('\n')).toContain('50 were refused');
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
