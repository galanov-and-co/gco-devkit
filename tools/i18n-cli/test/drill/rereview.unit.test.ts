/**
 * The re-review (drill/rereview.ts): each key by the cell that translated it in the drill, the corrective language-ID
 * pass, the retry, the verdict rule, and the run's ledger, record and resume, every call answered by the fake client
 * through the drill's spender.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { Spender } from '../../drill/arms.js';
import { acrossShards, rereview, runRereview, translatorVerdict } from '../../drill/rereview.js';
import type { DrillLanguage, RereviewCells, RereviewRecord } from '../../drill/rereview.js';
import { readSample } from '../../drill/sizes.js';
import { emptyLock, parseLock, serializeLock } from '../../src/lock/format.js';
import type { Entry, LanguageRecord } from '../../src/lock/format.js';
import { sourceHash, valueHash } from '../../src/lock/hash.js';
import { takeHold, HoldTimeout } from '../../src/lock/hold.js';
import { SpendStop } from '../../src/translate/budget.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { Cell, FakeScript, ReviewRequest } from '../../src/translate/client.js';
import type { LanguageId } from '../../src/translate/lid/index.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

const scratch = (): string => mkdtempSync(path.join(tmpdir(), 'gco-i18n-rereview-'));
const sample = readSample();
const KEYS = Object.keys(sample).filter((k) => k.startsWith('nav.'));
const en = Object.fromEntries(KEYS.map((k) => [k, sample[k]])) as SourceCatalog;
const FIRST = KEYS.slice(0, 5);
const RETRIED = KEYS.slice(5);
const cell = (row: string, model: string): Cell => ({ row, provider: 'claude', model, effort: 'high' });
const OPUS_HIGH = cell(DEFAULT_ROW, 'opus');
const FABLE_MAX = cell(RETRY_ROW, 'fable');
const cells: RereviewCells = { first: { translator: OPUS_HIGH, reviewer: FABLE_MAX, singleProvider: true }, retry: { translator: FABLE_MAX, reviewer: OPUS_HIGH, singleProvider: true } };
const codex = { row: DEFAULT_ROW, provider: 'codex', model: 'gpt' };
const tag = 'gn';
const fromCodexRecord: LanguageRecord = { keys: KEYS.length, failing: 0, verdict: { ...codex, value: 'usable' } };

function drilled(overrides: { catalog?: Record<string, string>; recorded?: LanguageRecord; first?: readonly string[]; keys?: readonly string[]; tag?: string } = {}): DrillLanguage {
  const keys = overrides.keys ?? KEYS;
  const at = overrides.tag ?? tag;
  const source = Object.fromEntries(keys.map((k) => [k, sample[k]])) as SourceCatalog;
  const catalog: TranslationCatalog = Object.fromEntries(keys.map((k) => [k, overrides.catalog?.[k] ?? fakeTranslation((source[k] as { message: string }).message, at)]));
  const entries: Record<string, Entry> = Object.fromEntries(
    keys.map((k) => [
      k,
      {
        source: sourceHash(source[k]!),
        value: valueHash(catalog[k] as string),
        kind: 'model',
        translator: (overrides.first ?? FIRST).includes(k) ? { row: DEFAULT_ROW, provider: 'claude', model: 'opus' } : { row: RETRY_ROW, provider: 'claude', model: 'fable' },
        review: { ...codex, result: 'pass' },
      } satisfies Entry,
    ]),
  );
  const recorded: LanguageRecord = overrides.recorded ?? { keys: keys.length, failing: 0, verdict: { row: DEFAULT_ROW, provider: 'claude', model: 'opus', value: 'native' } };
  return { tag: at, en: source, product: 'brief', keep: [], catalog, entries, recorded };
}

/** A marker long enough that five short labels pool into one passage. */
const MARK = 'QQ ooooo ooooo ooooo';
/** A fake GlotLID: a passage holding `QQ` reads as English (its passages are of short labels, which fail only as English), any other as the seed. */
const lidFake = (seen: string[][] = []): LanguageId => ({
  label: (texts) => {
    seen.push([...texts]);
    return Promise.resolve(texts.map((t) => ({ label: t.includes('QQ') ? 'eng_Latn' : 'gug_Latn', p: 0.9 })));
  },
  close: () => Promise.resolve(),
});

const spenderFor = (script: FakeScript, maxCalls = 50, dir = scratch()): Spender => new Spender(path.join(dir, 'rereview.lock'), { goAhead: 'p12-rereview-test', maxCalls, maxOutputTokens: 1_000_000 }, fakeClient(script));
const roles = (spender: Spender): string[] => spender.calls.map((c) => `${c.role}:${c.model}`);
const reviewer = (request: ReviewRequest): string => request.cell.model;

describe('the re-review', () => {
  it("reads a reviewer's correction as translate does: Ossetian's Latin look-alike is written as its own and kept", async () => {
    const [a] = FIRST as [string];
    const language = { ...drilled({ tag: 'os' }), keep: ['Færy'] };
    const cyrillic = `Færy ӕ ${language.catalog[a] as string}`;
    const spender = spenderFor({ review: (item, request) => (item.key === a && request.items.length > 1 ? { key: item.key, result: 'corrected', message: cyrillic.replace(' ӕ ', ' æ '), reason: 'closer' } : { key: item.key, result: 'pass' }) });
    const done = await rereview(spender, language, cells, undefined);
    expect(done.catalog[a]).toBe(cyrillic);
    expect(done.entries[a]).toMatchObject({ value: valueHash(cyrillic), review: { result: 'corrected', reason: 'closer' } });
    expect(roles(spender)).toEqual(['review-1:fable', 'review-2:fable', 'retried-review-1:opus']);
  });

  it('reviews first-pass keys twice on Fable and retried keys once on Opus, retrying only first-pass keys still disputed', async () => {
    const [a] = FIRST as [string];
    const [b] = RETRIED as [string];
    // The reviewer disputes a and b on every round: a correction the validators refuse (empty) is never kept.
    const spender = spenderFor({ review: (item) => ([a, b].includes(item.key) ? { key: item.key, result: 'corrected', message: '', reason: `wrong ${item.key}` } : { key: item.key, result: 'pass' }) });
    const done = await rereview(spender, drilled(), cells, undefined);
    expect(roles(spender)).toEqual(['review-1:fable', 'review-2:fable', 'retry-translate:fable', 'retry-review-1:opus', 'retried-review-1:opus']);
    expect(done.groups).toEqual({ firstPass: FIRST, retried: RETRIED });
    // a: the retry's translation, which the retry's reviewer disputed; b: kept, disputed, with no second retry.
    expect(done.entries[a]).toMatchObject({ translator: { model: 'fable', row: RETRY_ROW }, review: { model: 'opus', result: 'disputed' } });
    expect(done.entries[b]).toMatchObject({ translator: { model: 'fable' }, review: { model: 'opus', result: 'disputed', reason: `wrong ${b}` }, value: valueHash(drilled().catalog[b] as string) });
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
    const done = await rereview(spender, drilled(), cells, undefined);
    expect(roles(spender)).toEqual(['review-1:fable', 'review-2:fable', 'retried-review-1:opus']);
    expect(done.catalog[a]).toBe(fixed);
    expect(done.entries[a]).toMatchObject({ translator: { model: 'opus' }, review: { model: 'fable', result: 'corrected', reason: 'better' }, value: valueHash(fixed) });
  });

  it('translates a mislabelled passage again with the corrective note on Opus, then retries on Fable what still reads wrong', async () => {
    const marked = Object.fromEntries(KEYS.map((k) => [k, `${MARK} ${fakeTranslation((en[k] as { message: string }).message, tag)}`]));
    const seen: string[][] = [];
    // The corrective translate keeps the marker; the retry drops it.
    const spender = spenderFor({ translate: (item, request) => ({ message: `${request.cell.model === 'opus' ? `${MARK} ` : ''}${fakeTranslation(item.english, tag)}` }) });
    const done = await rereview(spender, drilled({ catalog: marked }), cells, lidFake(seen));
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
    // The retried keys keep the drill's marked text, now read as English.
    for (const k of RETRIED) expect(done.entries[k]).toMatchObject({ lid: 'failed', translator: { model: 'fable' } });
    expect(done.record.lid).toMatchObject({ failed: RETRIED.length });
  });

  it('reviews the corrective translate in two rounds, as the first pass', async () => {
    const marked = Object.fromEntries(KEYS.map((k) => [k, `${MARK} ${fakeTranslation((en[k] as { message: string }).message, tag)}`]));
    // The corrective translate (Opus) writes ZZ; Fable corrects ZZ to YY in its first round and passes YY in its second.
    const spender = spenderFor({
      translate: (item, request) => ({ message: `${request.cell.model === 'opus' ? 'ZZ ' : ''}${fakeTranslation(item.english, tag)}` }),
      review: (item) => (item.translation.startsWith('ZZ ') ? { key: item.key, result: 'corrected', message: item.translation.replace('ZZ ', 'YY '), reason: 'ZZ' } : { key: item.key, result: 'pass' }),
    });
    const done = await rereview(spender, drilled({ catalog: marked }), cells, lidFake());
    expect(roles(spender)).toEqual(['review-1:fable', 'corrective-translate:opus', 'corrective-review-1:fable', 'corrective-review-2:fable', 'retried-review-1:opus']);
    for (const k of FIRST) expect(done.entries[k]).toMatchObject({ translator: { model: 'opus' }, review: { model: 'fable', result: 'corrected', reason: 'ZZ' } });
    for (const k of FIRST) expect(done.catalog[k]).toMatch(/^YY /);
  });

  it('refuses before any call a language whose re-reviewer would be the drill\'s translator', async () => {
    // The drill with Fable on the default row: its keys are first-pass, and the default row's reviewer is Fable.
    const language = drilled();
    const fableDefault = { ...language, entries: Object.fromEntries(Object.entries(language.entries).map(([k, e]) => [k, { ...e, translator: { row: DEFAULT_ROW, provider: 'claude', model: 'fable' } }])) };
    const spender = spenderFor({});
    await expect(rereview(spender, fableDefault, cells, undefined)).rejects.toThrow(/refused before any call: 10 keys/);
    expect(spender.calls).toEqual([]);
  });

  it('carries the corrective note into the corrective translate', async () => {
    const marked = Object.fromEntries(FIRST.map((k) => [k, `${MARK} ${fakeTranslation((en[k] as { message: string }).message, tag)}`]));
    const client = fakeClient({});
    const spender = new Spender(path.join(scratch(), 'l.lock'), { goAhead: 'g', maxCalls: 50, maxOutputTokens: 1_000_000 }, client);
    await rereview(spender, drilled({ catalog: marked }), cells, lidFake());
    const corrective = client.requests.find((r) => r.kind === 'translate');
    expect(corrective?.items.map((i) => i.note)).toEqual(FIRST.map(() => expect.stringContaining('read this text as eng_Latn') as string));
  });

  it('retries every first-pass key after a "cannot" verdict and takes the retry\'s verdict for the batch', async () => {
    const spender = spenderFor({ verdict: (r) => (r.kind === 'review' && r.cell.model === 'fable' ? { value: 'cannot', reason: 'unreadable' } : { value: 'usable' }) });
    const done = await rereview(spender, drilled(), cells, undefined);
    expect(roles(spender)).toEqual(['review-1:fable', 'retry-translate:fable', 'retry-review-1:opus', 'retried-review-1:opus']);
    expect(done.batches[0]).toMatchObject({ retried: FIRST, verdict: { value: 'usable', model: 'fable' } });
  });
});

describe('the verdict rule', () => {
  it('takes the drill\'s verdict as the translator\'s only from its row\'s translator cell', () => {
    const of = (row: string, provider: string, model: string) => translatorVerdict({ keys: 1, failing: 0, verdict: { row, provider, model, value: 'usable' } }, cells);
    expect(of(codex.row, codex.provider, codex.model)).toEqual({ why: expect.stringContaining("not its row's translator") as string });
    expect(translatorVerdict(undefined, cells).verdict).toBeUndefined();
    expect(of(DEFAULT_ROW, 'claude', 'opus').verdict).toMatchObject({ value: 'usable', model: 'opus' });
    expect(of(RETRY_ROW, 'claude', 'fable').verdict).toMatchObject({ value: 'usable', model: 'fable' });
    // Claude, but not the row's translator: the default row's reviewer, or the retry row's.
    expect(of(DEFAULT_ROW, 'claude', 'fable').verdict).toBeUndefined();
    expect(of(RETRY_ROW, 'claude', 'opus').verdict).toBeUndefined();
  });

  it('is the lower of the translator\'s verdict and the latest batch\'s, with the strictest beside it', async () => {
    const opusUsable: LanguageRecord = { keys: KEYS.length, failing: 0, verdict: { row: DEFAULT_ROW, provider: 'claude', model: 'opus', value: 'usable' } };
    const native = await rereview(spenderFor({}), drilled({ recorded: opusUsable }), cells, undefined);
    expect([native.lastBatch.value, native.verdict.value, native.verdict.model, native.record.verdict?.value, native.strictest.value]).toEqual(['native', 'usable', 'opus', 'usable', 'usable']);
    // A Codex verdict gives no translator verdict: the latest batch's stands, both groups' batches standing for the
    // drill's one, the tie to the earlier (the first-pass keys', reviewed by Fable).
    const fromCodex = await rereview(spenderFor({}), drilled({ recorded: fromCodexRecord }), cells, undefined);
    expect([fromCodex.verdict.value, fromCodex.verdict.model]).toEqual(['native', 'fable']);
  });

  it('takes as the latest every re-review batch holding a key of the drill\'s last batch (the so case: split by group)', async () => {
    // The drill translated gn's ten nav keys in one batch; the re-review splits it by group, the retried keys' batch
    // last. Fable and the retry's Opus say cannot on the first-pass keys; Opus says usable on the retried keys.
    const split = { verdict: (r: { items: readonly { key: string }[] }) => (r.items.some((i) => FIRST.includes(i.key)) ? { value: 'cannot' as const, reason: 'unreadable' } : { value: 'usable' as const }) };
    const so = await rereview(spenderFor(split), drilled({ recorded: fromCodexRecord }), cells, undefined);
    expect([so.batches.map((b) => [b.group, b.verdict.value]), so.lastBatch.value, so.verdict.value, so.strictest.value]).toEqual([
      [
        ['first-pass', 'cannot'],
        ['retried', 'usable'],
      ],
      'cannot',
      'cannot',
      'cannot',
    ]);
  });

  it('counts a re-review batch that holds only some of the drill\'s last batch\'s keys, though another batch runs after it', async () => {
    // The drill cut sat's last batch as the 8 article keys. With 4 of them retried, the first-pass article keys pack
    // with the marketing keys into one batch (partly in the drill's last), and the retried article keys' batch runs
    // last.
    const all = Object.keys(sample);
    const retriedArticle = all.filter((k) => k.startsWith('article.')).slice(0, 4);
    const first = all.filter((k) => !retriedArticle.includes(k));
    const partial = { verdict: (r: { items: readonly { key: string }[] }) => (r.items.some((i) => i.key.startsWith('marketing.')) ? { value: 'cannot' as const, reason: 'unreadable' } : { value: 'usable' as const }) };
    const sat = await rereview(spenderFor(partial, 200), drilled({ tag: 'sat', keys: all, first, recorded: { ...fromCodexRecord, keys: all.length } }), cells, undefined);
    expect(sat.batches.map((b) => [b.group, b.verdict.value, b.keys.some((k) => k.startsWith('marketing.')) && b.keys.some((k) => k.startsWith('article.'))])).toEqual([
      ['first-pass', 'usable', false],
      ['first-pass', 'cannot', true],
      ['retried', 'usable', false],
    ]);
    expect([sat.lastBatch.value, sat.verdict.value]).toEqual(['cannot', 'cannot']);
  });

  it('leaves out the re-review batches holding none of the drill\'s last batch\'s keys', async () => {
    // sat's 128 keys took the drill three batches; its last holds the article keys alone.
    const all = Object.keys(sample);
    const last = all.filter((k) => k.startsWith('article.'));
    const notLast = { verdict: (r: { items: readonly { key: string }[] }) => (r.items.some((i) => last.includes(i.key)) ? { value: 'usable' as const } : { value: 'cannot' as const, reason: 'unreadable' }) };
    const sat = await rereview(spenderFor(notLast, 200), drilled({ tag: 'sat', keys: all, first: all, recorded: { ...fromCodexRecord, keys: all.length } }), cells, undefined);
    expect(sat.batches.length).toBeGreaterThan(1);
    expect([sat.lastBatch.value, sat.verdict.value, sat.strictest.value]).toEqual(['usable', 'usable', 'cannot']);
  });
});

describe('the run', () => {
  function drillRoot(tags: readonly string[] = [tag]): string {
    const root = path.join(scratch(), 'shard-1');
    mkdirSync(path.join(root, 'i18n'), { recursive: true });
    writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify({ i18n: { defaultLocale: 'en' } }));
    writeFileSync(path.join(root, 'i18n/en.json'), JSON.stringify(en));
    writeFileSync(path.join(root, 'i18n/brief.md'), 'brief');
    const lock = emptyLock();
    for (const at of tags) {
      const language = drilled({ tag: at });
      writeFileSync(path.join(root, `i18n/${at}.json`), JSON.stringify(language.catalog));
      lock.entries[at] = { ...language.entries };
      lock.languages[at] = language.recorded!;
    }
    writeFileSync(path.join(root, 'i18n/translate.lock'), serializeLock(lock));
    return path.dirname(root);
  }

  it('writes a product root with the ledger, the entries and the record, stops at the cap and resumes', async () => {
    const drill = drillRoot();
    const out = path.join(scratch(), 'out');
    mkdirSync(path.join(out, 'i18n'), { recursive: true });
    const lockFile = path.join(out, 'i18n/translate.lock');
    const stopped = new Spender(lockFile, { goAhead: 'g', maxCalls: 1, maxOutputTokens: 1_000_000 }, fakeClient({}));
    await expect(runRereview(stopped, { drill, tags: [tag], out, cells, lid: undefined })).rejects.toThrow(SpendStop);
    expect((JSON.parse(readFileSync(path.join(out, 'rereview.json'), 'utf8')) as RereviewRecord).aborted).toMatch(/1 of 1 calls/);
    expect(parseLock(readFileSync(lockFile, 'utf8'), lockFile).ledger['g']?.['aborted']).toMatch(/1 of 1 calls/);
    const resumed = new Spender(lockFile, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}));
    const record = await runRereview(resumed, { drill, tags: [tag], out, cells, lid: undefined });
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
    await runRereview(again, { drill, tags: [tag], out, cells, lid: undefined });
    expect(again.calls).toEqual([]);
  });

  it('refuses a second run on the same out while one runs', async () => {
    const drill = drillRoot();
    const out = path.join(scratch(), 'out');
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const fake = fakeClient({});
    const slow = { ...fake, review: async (r: ReviewRequest) => (await gate, fake.review(r)) };
    const first = runRereview(new Spender(path.join(out, 'i18n/translate.lock'), { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, slow), { drill, tags: [tag], out, cells, lid: undefined });
    const second = new Spender(path.join(scratch(), 'other.lock'), { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}));
    await expect(runRereview(second, { drill, tags: [tag], out, cells, lid: undefined })).rejects.toThrow(HoldTimeout);
    expect(second.calls).toEqual([]);
    open();
    expect(Object.keys((await first).languages)).toEqual([tag]);
    // Released: a third run takes the hold.
    takeHold(path.join(out, 'i18n/translate.run'), { timeoutMs: 0 }).release();
  });

  it('stops after a language whose lock shows a self-review', async () => {
    const drill = drillRoot();
    const out = path.join(scratch(), 'out');
    // A retry row reviewing on its own translator's model: the cannot verdict sends every first-pass key to it.
    const selfRetry: RereviewCells = { first: cells.first, retry: { translator: OPUS_HIGH, reviewer: OPUS_HIGH, singleProvider: true } };
    const spender = new Spender(path.join(out, 'i18n/translate.lock'), { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({ verdict: (r) => (r.cell.model === 'fable' ? { value: 'cannot', reason: 'x' } : { value: 'native' }) }));
    await expect(runRereview(spender, { drill, tags: [tag, 'other'], out, cells: selfRetry, lid: undefined })).rejects.toThrow(/5 entries reviewed on their translator's model/);
    const record = JSON.parse(readFileSync(path.join(out, 'rereview.json'), 'utf8')) as RereviewRecord;
    expect(record.aborted).toMatch(/reviewed on their translator's model/);
    // Not saved, so a resume re-reviews it rather than skipping it.
    expect(Object.keys(record.languages)).toEqual([]);
  });

  it('leaves a language failing the read-back out of the lock, so a resume saves the next', async () => {
    const drill = drillRoot([tag, 'yo']);
    const out = path.join(scratch(), 'out');
    const lockFile = path.join(out, 'i18n/translate.lock');
    const selfRetry: RereviewCells = { first: cells.first, retry: { translator: OPUS_HIGH, reviewer: OPUS_HIGH, singleProvider: true } };
    const failing = new Spender(lockFile, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({ verdict: (r) => (r.cell.model === 'fable' ? { value: 'cannot', reason: 'x' } : { value: 'native' }) }));
    await expect(runRereview(failing, { drill, tags: [tag], out, cells: selfRetry, lid: undefined })).rejects.toThrow(/reviewed on their translator's model/);
    const lock = parseLock(readFileSync(lockFile, 'utf8'), lockFile);
    expect([lock.entries[tag], lock.languages[tag], existsSync(path.join(out, `i18n/${tag}.json`))]).toEqual([undefined, undefined, false]);
    const resumed = new Spender(lockFile, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}));
    const record = await runRereview(resumed, { drill, tags: ['yo'], out, cells, lid: undefined });
    expect(Object.keys(record.languages)).toEqual(['yo']);
  });

  it('keeps the go-ahead\'s total across shards, reading the other shards\' ledgers at each call', async () => {
    const drill = drillRoot();
    const out = path.join(scratch(), 'out');
    const otherLock = path.join(scratch(), 'translate.lock');
    const other = new Spender(otherLock, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}));
    const lockFile = path.join(out, 'i18n/translate.lock');
    // The total is 3 calls; this shard's own cap is 10.
    const spender = new Spender(lockFile, { goAhead: 'g', maxCalls: 10, maxOutputTokens: 1_000_000 }, fakeClient({}), acrossShards('g', { calls: 3, outputTokens: 1_000_000 }, [otherLock, path.join(scratch(), 'absent.lock')]));
    await other.call('review', 'r', tag, OPUS_HIGH, 'p', ['x']);
    await other.call('review', 'r', tag, OPUS_HIGH, 'p', ['x']);
    await expect(runRereview(spender, { drill, tags: [tag], out, cells, lid: undefined })).rejects.toThrow(/spent across its shards: 1 calls .* here, 2 and \d+ in 2 other shards, of 3 calls/);
    expect(spender.calls).toHaveLength(1);
    expect(parseLock(readFileSync(lockFile, 'utf8'), lockFile).ledger['g']?.['aborted']).toMatch(/across its shards/);
  });
});
