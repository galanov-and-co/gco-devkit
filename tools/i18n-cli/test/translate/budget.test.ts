import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { emptyLock, readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import {
  ledgerOf,
  reserve,
  settleCall,
  SpendStop,
  stopMessage,
} from '../../src/translate/budget.js';
import type { Ledger, Spend } from '../../src/translate/budget.js';
import { fakeClient } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, runCheck, runPreflight, runSync } from '../helpers.js';
import { killDuring } from './killer.js';
import { CELLS, KEEP } from './prompts.js';
import { DEFAULT_ROW } from '../../src/translate/route.js';

const ledgerIn = (root: string, id: string) =>
  readLock(path.join(root, LOCK_FILE)).ledger[id] as Ledger | undefined;
const beyondMissing = (root: string) => runCheck(root).filter((p) => p.problem !== 'missing.');
const spend = (maxCalls: number, maxOutputTokens = 1_000_000): Spend => ({
  goAhead: 'owner-2026-09-30.a',
  maxCalls,
  maxOutputTokens,
});

function synced(): string {
  const root = copyFixture('web-only');
  runSync(root);
  return root;
}

describe('the ledger', () => {
  it("records a call before it is made, its estimate standing in, and settles it with the reply's tokens", () => {
    const lock = emptyLock();
    const caps = spend(5, 100);
    const record = reserve(lock, caps, {
      kind: 'translate',
      language: 'fr',
      row: DEFAULT_ROW,
      provider: 'claude',
      model: 'opus',
      outputTokens: 40,
    });
    expect(ledgerOf(lock, caps)).toEqual({
      calls: 1,
      outputTokens: 40,
      log: [{ ...record, estimated: true }],
    });
    settleCall(lock, caps, { record, inputTokens: 900, outputTokens: 55 });
    expect(ledgerOf(lock, caps)).toEqual({
      calls: 1,
      outputTokens: 55,
      log: [
        {
          kind: 'translate',
          language: 'fr',
          row: DEFAULT_ROW,
          provider: 'claude',
          model: 'opus',
          inputTokens: 900,
          outputTokens: 55,
        },
      ],
    });
  });

  it('refuses the call once either cap is reached', () => {
    const lock = emptyLock();
    const caps = spend(2, 100);
    const call = {
      kind: 'review' as const,
      language: 'fr',
      row: 'r',
      provider: 'codex',
      model: 'm',
      outputTokens: 60,
    };
    reserve(lock, caps, call);
    reserve(lock, caps, call);
    expect(() => reserve(lock, caps, call)).toThrow(SpendStop);
    const tokens = emptyLock();
    reserve(tokens, spend(10, 100), { ...call, outputTokens: 100 });
    expect(() => reserve(tokens, spend(10, 100), call)).toThrow(
      stopMessage(spend(10, 100), ledgerOf(tokens, spend(10, 100))),
    );
  });
});

describe("translate under a go-ahead's caps", () => {
  // Calls in order: 1 translate fr, 2 review fr, 3 translate ru, 4 review ru.
  it('a run capped at 3 calls stops at 3, logs the abort with its counts and leaves check-valid files', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, spend: spend(3) });
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual([
      'translate fr',
      'review fr',
      'translate ru',
    ]);
    const ledger = ledgerIn(root, 'owner-2026-09-30.a') as Ledger;
    expect(result.aborted).toBe(stopMessage(spend(3), ledger));
    expect(result.aborted).toMatch(
      /^go-ahead owner-2026-09-30\.a is spent: 3 of 3 calls and \d+ of 1000000 output tokens\. .*--go-ahead <new id>/,
    );
    expect(ledger.aborted).toBe(result.aborted);
    expect(
      ledger.log.map((c) => `${c.kind} ${c.language} ${c.row} ${c.provider} ${c.model}`),
    ).toEqual([
      `translate fr ${DEFAULT_ROW} claude opus`,
      `review fr ${DEFAULT_ROW} codex gpt-6.1-sol`,
      `translate ru ${DEFAULT_ROW} claude opus`,
    ]);
    expect(ledger.outputTokens).toBe(ledger.log.reduce((n, c) => n + c.outputTokens, 0));
    expect(
      ledger.log.every((c) => c.estimated === undefined && typeof c.inputTokens === 'number'),
    ).toBe(true);
    expect(runPreflight(root, 'translate')).toEqual([]);
    expect(
      beyondMissing(root).filter((p) => p.language !== 'en-XA' && p.language !== 'ar-XB'),
    ).toEqual([]);
    // The same id and flags again: no model call, the same stop.
    const again = fakeClient({ keep: KEEP });
    const second = await translate(root, { client: again, cells: CELLS, spend: spend(3) });
    expect(again.requests).toEqual([]);
    expect(second.aborted).toMatch(/--go-ahead <new id>/);
  });

  it('the output-token cap stops a run too; retries and re-reviews count', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, spend: spend(100, 1) });
    expect(client.requests).toHaveLength(1);
    expect(result.aborted).toMatch(/1 of 100 calls and \d+ of 1 output tokens/);
  });

  it("a later run under a new id spends from its own caps; the old id's record stays", async () => {
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, spend: spend(3) });
    const next = { ...spend(10), goAhead: 'owner-2026-09-30.b' };
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, spend: next });
    expect(result.aborted).toBeUndefined();
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual([
      'translate ru',
      'review ru',
    ]);
    expect(ledgerIn(root, 'owner-2026-09-30.a')?.calls).toBe(3);
    expect(ledgerIn(root, 'owner-2026-09-30.b')?.calls).toBe(2);
  });

  it('a run killed during its third call and resumed under the same id makes at most 1 more (the killed call is spent)', async () => {
    const root = synced();
    await killDuring(root, 3, spend(4));
    const killed = ledgerIn(root, 'owner-2026-09-30.a') as Ledger;
    expect(killed.calls).toBe(3);
    expect(killed.log.at(-1)).toMatchObject({ kind: 'translate', language: 'ru', estimated: true });
    expect(runPreflight(root, 'translate')).toEqual([]);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, spend: spend(4) });
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual(['translate ru']);
    expect(result.aborted).toMatch(/4 of 4 calls/);
  });

  it('a run killed during its third call of a 3-call go-ahead resumes with no call', async () => {
    const root = synced();
    await killDuring(root, 3, spend(3));
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, spend: spend(3) });
    expect(client.requests).toEqual([]);
    expect(result.aborted).toMatch(/3 of 3 calls/);
  });

  it('a run under its caps writes the ledger and makes a second run under the same id call nothing', async () => {
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, spend: spend(10) });
    const again = fakeClient({ keep: KEEP });
    const result = await translate(root, { client: again, cells: CELLS, spend: spend(10) });
    expect(again.requests).toEqual([]);
    expect(result.written).toEqual([]);
    expect(ledgerIn(root, 'owner-2026-09-30.a')).toMatchObject({ calls: 4 });
  });
});
