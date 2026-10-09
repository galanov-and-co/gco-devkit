import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Entry, LanguageRecord } from '../../src/lock/format.js';
import { readLock, writeLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import type { ReviewItem, Verdict } from '../../src/translate/client.js';
import { languageRecord, lower } from '../../src/translate/qualify.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runSync, writeJson } from '../helpers.js';
import { CELLS, fakeLid, KEEP, OPUS, SOL } from './prompts.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const cell = (c: typeof OPUS) => ({ row: c.row, provider: c.provider, model: c.model });
const FABLE = { row: RETRY_ROW, provider: 'claude', model: 'fable' };

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

function entry(fields: { disputed?: boolean; lid?: boolean; translator?: typeof FABLE; kind?: Entry['kind'] } = {}): Entry {
  return {
    source: 's',
    value: 'v',
    kind: fields.kind ?? 'model',
    translator: fields.translator ?? cell(OPUS),
    review: { ...cell(SOL), result: fields.disputed === true ? 'disputed' : 'pass' },
    ...(fields.lid === true ? { lid: 'failed' } : {}),
  };
}

/** A reviewer that corrects `keys` to their own text every round, so each ends disputed. */
const disputing = (keys: (key: string) => boolean) => (item: ReviewItem) =>
  keys(item.key) ? { key: item.key, result: 'corrected' as const, message: item.translation, reason: 'reads as a calque' } : { key: item.key, result: 'pass' as const };

describe('qualification signals (PD-15)', () => {
  it('counts model keys only; a key failing both signals counts once', () => {
    const record = languageRecord(
      'gn',
      { a: entry({ disputed: true, lid: true }), b: entry({ lid: true }), c: entry(), d: entry({ kind: 'manual' }), e: entry({ kind: 'copy' }) },
      undefined,
    );
    expect(record).toEqual({ keys: 3, failing: 2, lid: { ...cell(OPUS), failed: 2 }, disputed: { ...cell(SOL), count: 1 } });
  });

  it('language-ID is a signal only on the languages it labels', () => {
    expect(languageRecord('fr', { a: entry() }, undefined)).toEqual({ keys: 1, failing: 0, disputed: { ...cell(SOL), count: 0 } });
  });

  it('each signal names the cell behind most of its failing keys, the translator for language-ID', () => {
    const record = languageRecord('gn', { a: entry({ lid: true, translator: FABLE }), b: entry({ lid: true, translator: FABLE }), c: entry({ lid: true }), d: entry(), e: entry() }, undefined);
    expect(record.lid).toEqual({ ...FABLE, failed: 3 });
  });

  it('the lower verdict wins; on a tie the earlier', () => {
    const native: Verdict = { value: 'native' };
    const usable: Verdict = { value: 'usable', reason: 'stiff' };
    const cannot: Verdict = { value: 'cannot' };
    expect(lower(native, usable)).toBe(usable);
    expect(lower(cannot, usable)).toBe(cannot);
    expect(lower(usable, { value: 'usable' })).toBe(usable);
    expect(lower(undefined, native)).toBe(native);
  });
});

describe('qualification in a run: the lockfile record, the result and check share the threshold', () => {
  it('a clean run records its keys, no failures and the verdict with the cell that gave it', async () => {
    const root = synced('web-only');
    const client = fakeClient({ keep: KEEP, verdict: (r) => (r.kind === 'review' ? { value: 'usable', reason: 'stiff' } : { value: 'native' }) });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(lockOf(root).languages['fr']).toEqual({
      keys: 5,
      failing: 0,
      disputed: { ...cell(SOL), count: 0 },
      verdict: { ...cell(SOL), value: 'usable', reason: 'stiff' },
    });
    expect(result.languages['fr']?.over).toBeUndefined();
  });

  it('5 of 5 keys disputed is over the threshold: the result says so and check fails naming the reviewer cell', async () => {
    const root = synced('web-only');
    const result = await translate(root, { client: fakeClient({ keep: KEEP, review: disputing(() => true) }), cells: CELLS, only: ['fr'] });
    const over = `5 failing keys: 5 of 5 keys disputed on ${DEFAULT_ROW} (codex gpt-5.6-sol)`;
    expect(result.languages['fr']?.over).toBe(over);
    expect(lines(runCheck(root))).toContain(`i18n/fr.json: over the qualification threshold: ${over}. | translate its disputed keys again (gco-i18n translate --only fr --retry-disputed), or omit fr in .gco.spec.json.`);
  });

  it('4 disputed keys are under it: at least 5 failing keys are needed', async () => {
    const root = synced('web-only');
    const result = await translate(root, { client: fakeClient({ keep: KEEP, review: disputing((k) => k !== 'home.title') }), cells: CELLS, only: ['fr'] });
    expect(lockOf(root).languages['fr']).toMatchObject({ keys: 5, failing: 4 });
    expect(result.languages['fr']?.over).toBeUndefined();
    expect(lines(runCheck(root)).filter((l) => l.includes('qualification'))).toEqual([]);
  });

  it('a "cannot" verdict is over the threshold with no failing key', async () => {
    const root = synced('web-only');
    const client = fakeClient({ keep: KEEP, verdict: (r) => (r.kind === 'translate' ? { value: 'cannot', reason: 'no written standard' } : { value: 'native' }) });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(result.languages['fr']?.over).toBe(`a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`);
  });

  it('a first batch refused whole records its verdict: a language never translated is over the threshold on "cannot"', async () => {
    const root = synced('web-only');
    const client = fakeClient({
      keep: KEEP,
      translate: () => ({ message: 'Bonjour, {nom} !' }),
      verdict: (r) => (r.kind === 'translate' ? { value: 'cannot', reason: 'no written standard' } : { value: 'native' }),
    });
    const spend = { goAhead: 'g1', maxCalls: 3, maxOutputTokens: 1_000_000 };
    const result = await translate(root, { client, cells: CELLS, only: ['fr'], budget: 30, spend });
    const over = `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`;
    expect(result.aborted).toMatch(/3 of 3 calls/);
    expect(result.languages['fr']).toMatchObject({ translated: 0, verdict: { value: 'cannot' }, over });
    expect(lockOf(root).languages['fr']).toEqual({ keys: 0, failing: 0, verdict: { ...cell(OPUS), value: 'cannot', reason: 'no written standard' } });
    expect(lines(runCheck(root))).toContain(`i18n/fr.json: over the qualification threshold: ${over}. | omit fr in .gco.spec.json.`);
  });

  it('the latest batch verdict is kept: a later run judging native replaces an earlier "cannot"', async () => {
    const root = synced('web-only');
    await translate(root, { client: fakeClient({ keep: KEEP, verdict: () => ({ value: 'cannot' }) }), cells: CELLS, only: ['fr'] });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({ ...cell(OPUS), value: 'native' });
    expect(result.languages['fr']?.over).toBeUndefined();
  });

  it('a run that makes no call for a language keeps its verdict and recounts its keys when English drops one', async () => {
    const root = synced('web-only');
    await translate(root, { client: fakeClient({ keep: KEEP, verdict: () => ({ value: 'usable' }) }), cells: CELLS, only: ['fr'] });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    delete en['seo.home.title'];
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests).toEqual([]);
    expect(lockOf(root).languages['fr']).toMatchObject({ keys: 4, verdict: { ...cell(OPUS), value: 'usable' } });
  });

  it('a later run keeps a field of the record it does not know, and counts the disputed keys again from the entries', async () => {
    const root = synced('web-only');
    const review = disputing((key) => key.startsWith('home.'));
    await translate(root, { client: fakeClient({ keep: KEEP, review }), cells: CELLS, only: ['fr'] });
    const lock = lockOf(root);
    expect(lock.languages['fr']).toMatchObject({ keys: 5, failing: 2, disputed: { count: 2 } });
    lock.languages['fr'] = { ...(lock.languages['fr'] as LanguageRecord), since: '9.0.0' };
    writeLock(path.join(root, LOCK_FILE), lock);
    const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], retryDisputed: true });
    expect(run.languages['fr']?.unchanged).toEqual(['home.title', 'home.greeting']);
    expect(lockOf(root).languages['fr']).toMatchObject({ keys: 5, failing: 0, disputed: { count: 0 }, since: '9.0.0' });
  });

  it('a language language-ID does not label keeps no lid block of the record before, and check prints no threshold line from it', async () => {
    const root = synced('web-only');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    // Failures and a `lid` block on a language language-ID does not label: a registry change, or a hand edit.
    const lock = lockOf(root);
    const entries = lock.entries['fr'] ?? {};
    for (const [key, held] of Object.entries(entries)) if (held.kind === 'model') entries[key] = { ...held, lid: 'failed' };
    lock.languages['fr'] = { ...(lock.languages['fr'] as LanguageRecord), failing: 5, lid: { ...cell(OPUS), failed: 5 } };
    writeLock(path.join(root, LOCK_FILE), lock);
    const threshold = (): string[] => lines(runCheck(root)).filter((line) => line.includes('over the qualification threshold'));
    expect(threshold()).toEqual([expect.stringContaining('5 of 5 keys fail language-ID')]);
    const en = readJson<Record<string, { message: string; context?: string }>>(root, 'i18n/en.json');
    en['home.subtitle'] = { message: 'Stories for tonight', context: 'Line under the heading.' };
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    const record = lockOf(root).languages['fr'] as LanguageRecord;
    expect(record).toMatchObject({ keys: 6, failing: 5 });
    expect(record.lid).toBeUndefined();
    expect(threshold()).toEqual([]);
  });

  it('a record keeps no disputed block of the record before where no model entry left has a review', async () => {
    const root = synced('web-only');
    await translate(root, { client: fakeClient({ keep: KEEP, review: disputing(() => true) }), cells: CELLS, only: ['fr'] });
    expect(lockOf(root).languages['fr']).toMatchObject({ keys: 5, failing: 5, disputed: { count: 5 } });
    const en = readJson<Record<string, { message: string; translate?: boolean }>>(root, 'i18n/en.json');
    for (const value of Object.values(en)) if (value.translate !== false) value.message = `${value.message} again`;
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    // No review round: each key is written again with a translator and no review.
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], rounds: 0 });
    const record = lockOf(root).languages['fr'] as LanguageRecord;
    expect(record).toMatchObject({ keys: 5, failing: 0 });
    expect(record.disputed).toBeUndefined();
  });

  it('keys still mislabelled after the language-ID retry count, on the translator cell', async () => {
    const root = synced('tier3');
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], lid: fakeLid('gn', () => 'grn_Latn') });
    const failed = result.languages['gn']?.lid.length ?? 0;
    expect(failed).toBeGreaterThan(0);
    expect(lockOf(root).languages['gn']).toMatchObject({ failing: failed, lid: { ...cell(OPUS), failed } });
  });
});
