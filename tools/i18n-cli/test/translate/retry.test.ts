import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import type { Ledger } from '../../src/translate/budget.js';
import { fakeClient } from '../../src/translate/client.js';
import type { Cell, Request, ReviewItem, ReviewRequest } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, runSync } from '../helpers.js';
import { ASTRA, CELLS, FABLE, fakeLid, KEEP, OPUS, RETRY, SOL } from './prompts.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const cell = (c: Cell) => ({ row: c.row, provider: c.provider, model: c.model });
const summary = (requests: readonly Request[]) => requests.map((r) => `${r.kind} ${r.language} ${r.cell.model} ${r.items.map((i) => i.key).join()}`);

function synced(fixture = 'web-only'): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

/** A reviewer that corrects `key` to its own text on `row`, so it ends disputed there, and passes the rest. */
const disputesOn = (key: string, rows: readonly string[]) => (item: ReviewItem, request: ReviewRequest) =>
  item.key === key && rows.includes(request.cell.row) ? { key, result: 'corrected' as const, message: item.translation, reason: `stiff on ${request.cell.row}` } : { key: item.key, result: 'pass' as const };

describe('the reviewer runs on the other provider\'s cell of the translator\'s row', () => {
  it('no review call runs on its translation\'s provider, on either row, and the lockfile records both cells', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP, review: disputesOn('home.title', ['high-intelligence']) });
    await translate(root, { client, cells: CELLS, retry: RETRY, only: ['fr', 'ru'], spend: { goAhead: 'g', maxCalls: 100, maxOutputTokens: 1_000_000 } });
    const translators = new Map<string, Cell>();
    for (const request of client.requests) {
      if (request.kind === 'translate') for (const item of request.items) translators.set(`${request.language} ${item.key}`, request.cell);
      else for (const item of request.items) expect(request.cell.provider).not.toBe(translators.get(`${request.language} ${item.key}`)?.provider);
    }
    expect(new Set(client.requests.map((r) => r.cell.row))).toEqual(new Set(['high-intelligence', 'max-intelligence']));
    for (const entries of Object.values(lockOf(root).entries)) {
      for (const entry of Object.values(entries)) if (entry.kind === 'model') expect(entry.review?.provider).not.toBe(entry.translator?.provider);
    }
    // The ledger's per-call records: every review ran on another provider than each translate call of its language and row.
    const log = (lockOf(root).ledger['g'] as Ledger).log;
    const reviews = log.filter((c) => c.kind === 'review');
    expect(new Set(reviews.map((c) => c.row))).toEqual(new Set(['high-intelligence', 'max-intelligence']));
    for (const review of reviews) {
      const translates = log.filter((c) => c.kind === 'translate' && c.language === review.language && c.row === review.row);
      expect(translates.length).toBeGreaterThan(0);
      for (const translate of translates) expect(review.provider).not.toBe(translate.provider);
    }
  });

  it('with one provider logged in, review runs on the translator\'s cell, marked single-provider in the lockfile and the result', async () => {
    const root = synced();
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: { translator: OPUS, reviewer: OPUS, singleProvider: true }, only: ['fr'] });
    for (const entry of Object.values(lockOf(root).entries['fr'] ?? {})) {
      if (entry.kind === 'model') expect(entry.review).toMatchObject({ ...cell(OPUS), result: 'pass', 'single-provider': true });
    }
    expect(result.languages['fr']?.singleProvider).toBe(true);
  });

  it('with both logged in, no entry is marked single-provider', async () => {
    const root = synced();
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    for (const entry of Object.values(lockOf(root).entries['fr'] ?? {})) expect(entry.review?.['single-provider']).toBeUndefined();
    expect(result.languages['fr']?.singleProvider).toBeUndefined();
  });
});

describe('the option-C retry on max-intelligence (PD-27)', () => {
  it('a key disputed on the default row and passed on max-intelligence is undisputed, the lockfile naming max-intelligence', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP, review: disputesOn('home.greeting', ['high-intelligence']) });
    const result = await translate(root, { client, cells: CELLS, retry: RETRY, only: ['fr'] });
    expect(summary(client.requests).slice(3)).toEqual(['translate fr fable home.greeting', 'review fr astra home.greeting']);
    expect(result.languages['fr']?.disputed).toEqual([]);
    expect(result.languages['fr']?.retried).toEqual(['home.greeting']);
    expect(lockOf(root).entries['fr']?.['home.greeting']).toMatchObject({ translator: cell(FABLE), review: { ...cell(ASTRA), result: 'pass' } });
    expect(lockOf(root).entries['fr']?.['home.title']).toMatchObject({ translator: cell(OPUS), review: cell(SOL) });
    expect(lockOf(root).languages['fr']).toMatchObject({ failing: 0 });
  });

  it('a key disputed on both rows counts, on max-intelligence', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP, review: disputesOn('home.greeting', ['high-intelligence', 'max-intelligence']) });
    const result = await translate(root, { client, cells: CELLS, retry: RETRY, only: ['fr'] });
    expect(result.languages['fr']?.disputed).toEqual([{ key: 'home.greeting', reason: 'stiff on max-intelligence' }]);
    expect(lockOf(root).entries['fr']?.['home.greeting']).toMatchObject({ translator: cell(FABLE), review: { ...cell(ASTRA), result: 'disputed' } });
    expect(lockOf(root).languages['fr']).toMatchObject({ failing: 1, disputed: { ...cell(ASTRA), count: 1 } });
  });

  it('a "cannot" batch is retried whole; the retry\'s verdict is the batch\'s', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP, verdict: (r) => (r.kind === 'translate' && r.cell.row === 'high-intelligence' ? { value: 'cannot', reason: 'no standard' } : { value: 'usable' }) });
    const result = await translate(root, { client, cells: CELLS, retry: RETRY, only: ['fr'] });
    const retried = client.requests.filter((r) => r.cell.row === 'max-intelligence');
    expect(retried.map((r) => r.kind)).toEqual(['translate', 'review']);
    expect(retried[0]?.items).toHaveLength(5);
    expect(result.languages['fr']?.verdict).toEqual({ value: 'usable' });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({ ...cell(FABLE), value: 'usable' });
    expect(result.languages['fr']?.over).toBeUndefined();
  });

  it('a readable "cannot" stays the batch\'s verdict when the retry row\'s answers have none readable', async () => {
    const root = synced();
    const unreadable = () => ({ value: 'unreadable' }) as unknown as { value: 'usable' };
    const client = fakeClient({ keep: KEEP, verdict: (r) => (r.cell.row !== 'high-intelligence' ? unreadable() : r.kind === 'translate' ? { value: 'cannot', reason: 'no standard' } : { value: 'native' }) });
    const result = await translate(root, { client, cells: CELLS, retry: RETRY, only: ['fr'] });
    expect(client.requests.filter((r) => r.cell.row === 'max-intelligence').map((r) => r.kind)).toEqual(['translate', 'review']);
    expect(lockOf(root).languages['fr']?.verdict).toEqual({ ...cell(OPUS), value: 'cannot', reason: 'no standard' });
    expect(result.languages['fr']?.over).toBe('a "cannot" verdict from high-intelligence (claude opus): no standard');
  });

  it('a "cannot" on both rows is over the threshold, naming max-intelligence', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP, verdict: (r) => (r.kind === 'translate' ? { value: 'cannot', reason: 'no standard' } : { value: 'native' }) });
    const result = await translate(root, { client, cells: CELLS, retry: RETRY, only: ['fr'] });
    expect(result.languages['fr']?.over).toBe('a "cannot" verdict from max-intelligence (claude fable): no standard');
  });

  it('a passage still mislabelled after the language-ID retry is retried on max-intelligence; labelled right there, it passes', async () => {
    const root = synced('tier3');
    const lid = fakeLid('gn', (_text, call) => (call <= 2 ? 'grn_Latn' : undefined));
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, retry: RETRY, only: ['gn'], lid });
    expect(client.requests.map((r) => `${r.kind} ${r.cell.row}`)).toEqual([
      'translate high-intelligence',
      'review high-intelligence',
      'translate high-intelligence',
      'review high-intelligence',
      'translate max-intelligence',
      'review max-intelligence',
    ]);
    expect(result.languages['gn']?.lid).toEqual([]);
    expect(result.languages['gn']?.retried.length).toBeGreaterThan(0);
  });

  it('mislabelled on both rows: the keys count, on the retry\'s translator cell', async () => {
    const root = synced('tier3');
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, retry: RETRY, only: ['gn'], lid: fakeLid('gn', () => 'grn_Latn') });
    const failed = result.languages['gn']?.lid.length ?? 0;
    expect(failed).toBeGreaterThan(0);
    expect(lockOf(root).languages['gn']).toMatchObject({ lid: { ...cell(FABLE), failed } });
  });

  it('with no retry row (--category, or options A and B), nothing runs on max-intelligence', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP, review: disputesOn('home.greeting', ['high-intelligence']) });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests.every((r) => r.cell.row === 'high-intelligence')).toBe(true);
    expect(result.languages['fr']?.disputed.map((d) => d.key)).toEqual(['home.greeting']);
  });
});
