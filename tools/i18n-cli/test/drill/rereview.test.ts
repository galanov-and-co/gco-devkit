/**
 * Step 9's re-review (drill/rereview.ts): each key by the cell step 5 translated it, the corrective language-ID pass,
 * the option-C retry, the verdict rule, and the run's ledger, record and resume, every call answered by the fake
 * client through the drill's spender.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { emptyLock, parseLock, serializeLock } from '../../src/lock/format.js';
import type { Entry, LanguageRecord } from '../../src/lock/format.js';
import { sourceHash, valueHash } from '../../src/lock/hash.js';
import { SpendStop } from '../../src/translate/budget.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { Cell, FakeScript, ReviewRequest } from '../../src/translate/client.js';
import type { LanguageId } from '../../src/translate/lid/index.js';
import { Spender } from '../../drill/arms.js';
import { rereview, runRereview, translatorVerdict } from '../../drill/rereview.js';
import type { RereviewCells, RereviewRecord, Step5Language } from '../../drill/rereview.js';
import { readSample } from '../../drill/sizes.js';

const scratch = (): string => mkdtempSync(path.join(tmpdir(), 'gco-i18n-rereview-'));
const sample = readSample();
const KEYS = Object.keys(sample).filter((k) => k.startsWith('nav.'));
const en = Object.fromEntries(KEYS.map((k) => [k, sample[k]])) as SourceCatalog;
const FIRST = KEYS.slice(0, 5);
const RETRIED = KEYS.slice(5);
const cell = (row: string, model: string): Cell => ({ row, provider: 'claude', model, effort: 'high' });
const OPUS_HIGH = cell('high-intelligence', 'opus');
const FABLE_MAX = cell('max-intelligence', 'fable');
const cells: RereviewCells = { first: { translator: OPUS_HIGH, reviewer: FABLE_MAX, singleProvider: true }, retry: { translator: FABLE_MAX, reviewer: OPUS_HIGH, singleProvider: true } };
const codex = { row: 'high-intelligence', provider: 'codex', model: 'gpt' };
const tag = 'gn';

function step5(overrides: { catalog?: Record<string, string>; recorded?: LanguageRecord; first?: readonly string[] } = {}): Step5Language {
  const catalog: TranslationCatalog = Object.fromEntries(KEYS.map((k) => [k, overrides.catalog?.[k] ?? fakeTranslation((en[k] as { message: string }).message, tag)]));
  const entries: Record<string, Entry> = Object.fromEntries(
    KEYS.map((k) => [
      k,
      {
        source: sourceHash(en[k] as SourceCatalog[string]),
        value: valueHash(catalog[k] as string),
        kind: 'model',
        translator: (overrides.first ?? FIRST).includes(k) ? { row: 'high-intelligence', provider: 'claude', model: 'opus' } : { row: 'max-intelligence', provider: 'claude', model: 'fable' },
        review: { ...codex, result: 'pass' },
      } satisfies Entry,
    ]),
  );
  const recorded: LanguageRecord = overrides.recorded ?? { keys: KEYS.length, failing: 0, verdict: { row: 'high-intelligence', provider: 'claude', model: 'opus', value: 'native' } };
  return { tag, en, product: 'brief', keep: [], catalog, entries, recorded };
}

/** A marker long enough that five short labels pool into one passage. */
const MARK = 'QQ ooooo ooooo ooooo';
/** A fake GlotLID: a passage holding `QQ` reads as Spanish, any other as the language's seed. */
const lidFake = (seen: string[][] = []): LanguageId => ({
  label: (texts) => {
    seen.push([...texts]);
    return Promise.resolve(texts.map((t) => ({ label: t.includes('QQ') ? 'spa_Latn' : 'gug_Latn', p: 0.9 })));
  },
  close: () => Promise.resolve(),
});

const spenderFor = (script: FakeScript, maxCalls = 50, dir = scratch()): Spender => new Spender(path.join(dir, 'rereview.lock'), { goAhead: 'p12-rereview-test', maxCalls, maxOutputTokens: 1_000_000 }, fakeClient(script));
const roles = (spender: Spender): string[] => spender.calls.map((c) => `${c.role}:${c.model}`);
const reviewer = (request: ReviewRequest): string => request.cell.model;

describe('the re-review', () => {
  it('reviews first-pass keys twice on Fable and retried keys once on Opus, retrying only first-pass keys still disputed', async () => {
    const [a] = FIRST as [string];
    const [b] = RETRIED as [string];
    // The reviewer disputes a and b on every round: a correction the validators refuse (empty) is never kept.
    const spender = spenderFor({ review: (item) => ([a, b].includes(item.key) ? { key: item.key, result: 'corrected', message: '', reason: `wrong ${item.key}` } : { key: item.key, result: 'pass' }) });
    const done = await rereview(spender, step5(), cells, undefined);
    expect(roles(spender)).toEqual(['review-1:fable', 'review-2:fable', 'retry-translate:fable', 'retry-review-1:opus', 'retried-review-1:opus']);
    expect(done.groups).toEqual({ firstPass: FIRST, retried: RETRIED });
    // a: the retry's translation, which the retry's reviewer disputed; b: kept, disputed, with no second retry.
    expect(done.entries[a]).toMatchObject({ translator: { model: 'fable', row: 'max-intelligence' }, review: { model: 'opus', result: 'disputed' } });
    expect(done.entries[b]).toMatchObject({ translator: { model: 'fable' }, review: { model: 'opus', result: 'disputed', reason: `wrong ${b}` }, value: valueHash(step5().catalog[b] as string) });
    expect(done.batches.map((x) => [x.group, x.retried])).toEqual([
      ['first-pass', [a]],
      ['retried', []],
    ]);
    expect(done.record).toMatchObject({ keys: KEYS.length, failing: 2, disputed: { count: 2, model: 'opus' } });
    // Every key's entry names a reviewer other than its translator.
    expect(Object.values(done.entries).filter((e) => e.translator?.model === e.review?.model)).toEqual([]);
  });

  it('keeps a valid correction as corrected, reviewed again in round 2', async () => {
    const [a] = FIRST as [string];
    const fixed = fakeTranslation('Home page', tag);
    const spender = spenderFor({ review: (item, request) => (item.key === a && reviewer(request) === 'fable' && item.translation !== fixed ? { key: a, result: 'corrected', message: fixed, reason: 'better' } : { key: item.key, result: 'pass' }) });
    const done = await rereview(spender, step5(), cells, undefined);
    expect(roles(spender)).toEqual(['review-1:fable', 'review-2:fable', 'retried-review-1:opus']);
    expect(done.catalog[a]).toBe(fixed);
    expect(done.entries[a]).toMatchObject({ translator: { model: 'opus' }, review: { model: 'fable', result: 'corrected', reason: 'better' }, value: valueHash(fixed) });
  });

  it('translates a mislabelled passage again with the corrective note on Opus, then retries on Fable what still reads wrong', async () => {
    const marked = Object.fromEntries(KEYS.map((k) => [k, `${MARK} ${fakeTranslation((en[k] as { message: string }).message, tag)}`]));
    const seen: string[][] = [];
    // The corrective translate keeps the marker; the retry drops it.
    const spender = spenderFor({ translate: (item, request) => ({ message: `${request.cell.model === 'opus' ? `${MARK} ` : ''}${fakeTranslation(item.english, tag)}` }) });
    const done = await rereview(spender, step5({ catalog: marked }), cells, lidFake(seen));
    expect(roles(spender)).toEqual([
      'review-1:fable',
      'corrective-translate:opus',
      'corrective-review-1:fable',
      'retry-translate:fable',
      'retry-review-1:opus',
      'retried-review-1:opus',
    ]);
    const corrective = spender.calls[1];
    expect(corrective?.items).toBe(FIRST.length);
    expect(done.batches[0]).toMatchObject({ corrective: FIRST, retried: FIRST });
    for (const k of FIRST) expect(done.entries[k]).toMatchObject({ translator: { model: 'fable' } });
    for (const k of FIRST) expect(done.entries[k]?.['lid']).toBeUndefined();
    // The retried keys keep step 5's marked text, now read as Spanish.
    for (const k of RETRIED) expect(done.entries[k]).toMatchObject({ lid: 'failed', translator: { model: 'fable' } });
    expect(done.record.lid).toMatchObject({ failed: RETRIED.length });
  });

  it('carries the corrective note into the corrective translate', async () => {
    const marked = Object.fromEntries(FIRST.map((k) => [k, `${MARK} ${fakeTranslation((en[k] as { message: string }).message, tag)}`]));
    const client = fakeClient({});
    const spender = new Spender(path.join(scratch(), 'l.lock'), { goAhead: 'g', maxCalls: 50, maxOutputTokens: 1_000_000 }, client);
    await rereview(spender, step5({ catalog: marked }), cells, lidFake());
    const corrective = client.requests.find((r) => r.kind === 'translate');
    expect(corrective?.items.map((i) => i.note)).toEqual(FIRST.map(() => expect.stringContaining('read this text as spa_Latn')));
  });

  it('retries every first-pass key after a "cannot" verdict and takes the retry\'s verdict for the batch', async () => {
    const spender = spenderFor({ verdict: (r) => (r.kind === 'review' && r.cell.model === 'fable' ? { value: 'cannot', reason: 'unreadable' } : { value: 'usable' }) });
    const done = await rereview(spender, step5(), cells, undefined);
    expect(roles(spender)).toEqual(['review-1:fable', 'retry-translate:fable', 'retry-review-1:opus', 'retried-review-1:opus']);
    expect(done.batches[0]).toMatchObject({ retried: FIRST, verdict: { value: 'usable', model: 'fable' } });
  });
});

describe('the verdict rule', () => {
  it('takes step 5\'s verdict as the translator\'s only from a Claude cell', () => {
    expect(translatorVerdict({ keys: 1, failing: 0, verdict: { ...codex, value: 'usable' } })).toEqual({ why: expect.stringContaining('a Codex review') });
    expect(translatorVerdict(undefined).verdict).toBeUndefined();
    expect(translatorVerdict({ keys: 1, failing: 0, verdict: { row: 'high-intelligence', provider: 'claude', model: 'opus', value: 'usable' } }).verdict).toMatchObject({ value: 'usable', model: 'opus' });
  });

  it('is the lower of the translator\'s verdict and the latest batch\'s, with the strictest beside it', async () => {
    const opusUsable: LanguageRecord = { keys: KEYS.length, failing: 0, verdict: { row: 'high-intelligence', provider: 'claude', model: 'opus', value: 'usable' } };
    const native = await rereview(spenderFor({}), step5({ recorded: opusUsable }), cells, undefined);
    expect([native.lastBatch.value, native.verdict.value, native.verdict.model, native.record.verdict?.value, native.strictest.value]).toEqual(['native', 'usable', 'opus', 'usable', 'usable']);
    // A Codex verdict gives no translator verdict: the latest batch's stands (the retried keys', reviewed by Opus).
    const fromCodex = await rereview(spenderFor({}), step5({ recorded: { keys: KEYS.length, failing: 0, verdict: { ...codex, value: 'usable' } } }), cells, undefined);
    expect([fromCodex.verdict.value, fromCodex.verdict.model]).toEqual(['native', 'opus']);
    // The latest batch, not the strictest: the retried keys come last, so their native stands over the first-pass usable.
    const fableUsable = { verdict: (r: { cell: Cell }) => ({ value: r.cell.model === 'fable' ? ('usable' as const) : ('native' as const) }) };
    const mixed = await rereview(spenderFor(fableUsable), step5(), cells, undefined);
    expect([mixed.verdict.value, mixed.strictest.value, mixed.batches.map((b) => b.group)]).toEqual(['native', 'usable', ['first-pass', 'retried']]);
    // Batches run in the order of their last key: with the first-pass keys last, theirs is the latest.
    const swapped = await rereview(spenderFor(fableUsable), step5({ first: RETRIED }), cells, undefined);
    expect([swapped.verdict.value, swapped.batches.map((b) => b.group)]).toEqual(['usable', ['retried', 'first-pass']]);
  });
});

describe('the run', () => {
  function step5Root(): string {
    const root = path.join(scratch(), 'shard-1');
    mkdirSync(path.join(root, 'i18n'), { recursive: true });
    const language = step5();
    writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify({ i18n: { defaultLocale: 'en' } }));
    writeFileSync(path.join(root, 'i18n/en.json'), JSON.stringify(en));
    writeFileSync(path.join(root, 'i18n/brief.md'), 'brief');
    writeFileSync(path.join(root, `i18n/${tag}.json`), JSON.stringify(language.catalog));
    const lock = emptyLock();
    lock.entries[tag] = { ...language.entries };
    lock.languages[tag] = language.recorded as LanguageRecord;
    writeFileSync(path.join(root, 'i18n/translate.lock'), serializeLock(lock));
    return path.dirname(root);
  }

  it('writes a product root with the ledger, the entries and the record, stops at the cap and resumes', async () => {
    const drill = step5Root();
    const out = path.join(scratch(), 'out');
    mkdirSync(path.join(out, 'i18n'), { recursive: true });
    const lockFile = path.join(out, 'i18n/translate.lock');
    const stopped = new Spender(lockFile, { goAhead: 'g', maxCalls: 1, maxOutputTokens: 1_000_000 }, fakeClient({}));
    await expect(runRereview(stopped, { step5: drill, tags: [tag], out, cells, lid: undefined })).rejects.toThrow(SpendStop);
    expect((JSON.parse(readFileSync(path.join(out, 'rereview.json'), 'utf8')) as RereviewRecord).aborted).toMatch(/1 of 1 calls/);
    const resumed = new Spender(lockFile, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}));
    const record = await runRereview(resumed, { step5: drill, tags: [tag], out, cells, lid: undefined });
    expect(Object.keys(record.languages)).toEqual([tag]);
    expect(record.resumed).toHaveLength(1);
    const lock = parseLock(readFileSync(lockFile, 'utf8'), lockFile);
    // The stopped run's one call, then the resumed language's two: the first-pass review and the retried review.
    expect(lock.ledger['g']?.calls).toBe(1 + 2);
    expect(Object.keys(lock.entries[tag] ?? {})).toHaveLength(KEYS.length);
    expect(lock.languages[tag]?.verdict?.value).toBe('native');
    expect(existsSync(path.join(out, `i18n/${tag}.json`)) && existsSync(path.join(out, 'i18n/en.json'))).toBe(true);
    // A third run makes no call.
    const again = new Spender(lockFile, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}));
    await runRereview(again, { step5: drill, tags: [tag], out, cells, lid: undefined });
    expect(again.calls).toEqual([]);
  });
});
