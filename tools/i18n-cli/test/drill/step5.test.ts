/**
 * Step 5's bar run (phase-12-drill.md Q2): over a synthetic report it records the error-report verdict and the arms'
 * limbs (a)–(c) before the qualification effect starts, and an arm failing (a) makes no qualification-effect call.
 * The evidence builder reads the quality report, the lock and the arms' records into the bars' input.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { emptyLock, writeLock } from '../../src/lock/format.js';
import { loadPool } from '../../drill/plant-pool.js';
import { barInput, cannotBatches, effectOf, plantsOf, readProduct } from '../../drill/evidence.js';
import { PLANTS } from '../../drill/sizes.js';
import { barRun, effectAfterBars, mSteps } from '../../drill/step5.js';
import type { BarRun } from '../../drill/step5.js';
import { ARM_BASE, arms, L23, l23Tag, whole } from './bar-fixtures.js';

const scratch = (): string => mkdtempSync(path.join(tmpdir(), 'gco-i18n-step5-'));
const pool = loadPool(PLANTS);

describe('step 5’s bar run', () => {
  it('records the error-report verdict and the arms’ limbs (a)–(c) before the effect starts', async () => {
    const file = path.join(scratch(), 'bar-run.json');
    const record = barRun(whole(), file, () => '2026-10-05T00:00:00Z');
    expect(record.verdicts.errorReports.kept).toBe(true);
    expect(record.verdicts.arm2?.limbs.map((l) => l.limb.slice(0, 3))).toEqual(['(a)', '(b)', '(c)']);
    expect(record.effectArms).toEqual(['arm2', 'arm3']);
    const seen: string[] = [];
    const runner = (arm: string) => async (): Promise<void> => {
      seen.push(`${arm}:${String(existsSync(file))}:${(JSON.parse(readFileSync(file, 'utf8')) as BarRun).at}`);
    };
    await effectAfterBars(file, { arm2: runner('arm2'), arm3: runner('arm3') });
    expect(seen).toEqual(['arm2:true:2026-10-05T00:00:00Z', 'arm3:true:2026-10-05T00:00:00Z']);
  });

  it('makes no effect call for an arm failing (a)', async () => {
    const file = path.join(scratch(), 'bar-run.json');
    const record = barRun(whole({ outcome: (_j, k) => ({ arm2: k === 0, control: k === 0, arm3: k === 0 }) }), file);
    expect(record.verdicts.arm2?.failed).toEqual(['(a) catches what the reviewer missed']);
    const calls: string[] = [];
    await effectAfterBars(file, { arm2: async () => void calls.push('arm2'), arm3: async () => void calls.push('arm3') });
    expect(calls).toEqual(['arm3']);
  });

  it('makes no effect call while M leaves the arms unjudged, nor before a bar run is written', async () => {
    const dir = scratch();
    const file = path.join(dir, 'bar-run.json');
    const calls: string[] = [];
    const runners = { arm2: async () => void calls.push('arm2'), arm3: async () => void calls.push('arm3') };
    await expect(effectAfterBars(file, runners)).rejects.toThrow(/no bar run/);
    barRun(whole({ ...ARM_BASE, missed: (j) => (j < 10 ? 2 : 0) }), file);
    await effectAfterBars(file, runners);
    expect(calls).toEqual([]);
  });
});

describe('M at each size of the arms\' sample', () => {
  const sampleAt = (k: number): string[] => Array.from({ length: Math.min(36 + 18 * k, L23) }, (_, j) => l23Tag(j));

  it('extends while M less its top share is under 30, and reads unmeasurable at all of L23', () => {
    const steps = mSteps(arms({ missed: () => 0, outcome: () => ({}) }), sampleAt);
    expect(steps.map((s) => [s.sample, s.m, s.top, s.state])).toEqual([
      [36, 0, null, 'extend'],
      [L23, 0, null, 'unmeasurable'],
    ]);
  });

  it('stops at the first size it can judge, naming the top language and its share', () => {
    const steps = mSteps(arms({ missed: (j) => (j < 36 ? (j === 3 ? 2 : 1) : 0), outcome: () => ({}) }), sampleAt);
    expect(steps.map((s) => [s.sample, s.m, s.top, s.topShare, s.mLessTop, s.state])).toEqual([[36, 37, l23Tag(3), 2, 35, 'judge']]);
  });

  it('records the steps in the bar run', () => {
    const file = path.join(scratch(), 'bar-run.json');
    const input = arms({ missed: () => 0, outcome: () => ({}) });
    const steps = mSteps(input, sampleAt);
    const record = barRun({ ...input, arms: { ...input.arms, sample: sampleAt(steps.length - 1) } }, file, undefined, steps);
    expect([record.verdicts.m.state, record.mSteps?.length, record.verdicts.arm2, record.effectArms]).toEqual(['unmeasurable', 2, undefined, []]);
  });
});

describe('the evidence builder', () => {
  /**
   * One product holding gn (Tier 3): two units, read twice; two judged plants, in a batch one of whose keys was
   * retried; one dropped by the translator; and one in a batch whose every key the lock shows retried onto the retry
   * row (a `cannot` batch), not judged. Another language's call record between gn's records ends nothing of gn's.
   */
  function product(): string {
    const root = scratch();
    mkdirSync(path.join(root, 'i18n'));
    const en = { 'a.one': { message: 'One two three', context: 'c' }, 'a.two': { message: 'Four five', context: 'c' } };
    writeFileSync(path.join(root, 'i18n/en.json'), JSON.stringify(en));
    const lock = emptyLock();
    lock.languages['gn'] = { keys: 2, failing: 1, disputed: { row: 'r', provider: 'p', model: 'm', count: 1 } };
    const entry = (row: string) => ({ source: 's', value: 'v', kind: 'model' as const, translator: { row, provider: 'claude', model: 'm' } });
    lock.entries['gn'] = { 'a.one': entry('high-intelligence'), 'a.two': entry('max-intelligence'), 'b.three': entry('max-intelligence') };
    writeLock(path.join(root, 'i18n/translate.lock'), lock);
    const [p1, p2, p3, p4] = pool as [(typeof pool)[number], (typeof pool)[number], (typeof pool)[number], (typeof pool)[number]];
    const rows = [
      { type: 'go-ahead', id: 'g' },
      { type: 'call', kind: 'translate', language: 'gn', outputTokens: 100, englishBytes: 50, responseCharacters: 200, plants: 2 },
      { type: 'call', kind: 'review', language: 'gn', outputTokens: 80, englishBytes: 50, responseCharacters: 400, spanCharacters: 100 },
      { type: 'call', kind: 'translate', language: 'yy', outputTokens: 0, englishBytes: 0, responseCharacters: 0, plants: 0 },
      { type: 'item', language: 'gn', key: 'a.two', words: 2, spans: [{ severity: 'major', category: 'accuracy', span: 'x' }] },
      { type: 'item', language: 'gn', key: 'a.one', words: 3, spans: [] },
      { type: 'item', language: 'gn', key: 'a.one', words: 3, spans: [{ severity: 'minor', category: 'style', span: 'y' }] },
      { type: 'plant', language: 'gn', key: 'p.1', id: p2.id, translation: 'xx', characters: 2, caught: true, caughtByCorrection: false },
      { type: 'plant', language: 'gn', key: 'p.2', id: p1.id, translation: 'yyyy', characters: 4, caught: false, caughtByCorrection: false },
      { type: 'plant', language: 'gn', key: 'p.3', id: p3.id, translation: null, characters: 0, caught: false, caughtByCorrection: false },
      { type: 'call', kind: 'translate', language: 'gn', outputTokens: 0, englishBytes: 0, responseCharacters: 0, plants: 1 },
      { type: 'call', kind: 'review', language: 'gn', outputTokens: 0, englishBytes: 0, responseCharacters: 0, spanCharacters: 0 },
      { type: 'plant', language: 'gn', key: 'p.4', id: p4.id, translation: 'zzz', characters: 3, caught: false, caughtByCorrection: false },
      { type: 'item', language: 'gn', key: 'b.three', words: 1, spans: [] },
    ];
    writeFileSync(path.join(root, 'quality-report.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
    return root;
  }

  it('reads units in catalog order, the last record of each, plants in pool order, and the signals', () => {
    const input = barInput({ products: [readProduct(product())], pool, template: { 'x.y': { message: 'Hello there', context: '' } } as never });
    expect(input.languages.map((l) => l.tag)).toEqual(['gn']);
    const gn = input.languages[0];
    expect(gn?.units).toEqual([
      { index: 1, words: 3, points: 1 },
      { index: 2, words: 2, points: 5 },
    ]);
    expect(gn?.plants.map((p) => [p.position, p.judged, p.caught])).toEqual([
      [1, true, false],
      [2, true, true],
      [3, false, false],
      [4, false, false],
    ]);
    expect([gn?.disputeRate, gn?.lidRate, gn?.passesSignals]).toEqual([0.5, null, true]);
    expect(input.costs.errorReports).toEqual({ spanTokens: 20, firstReviewTokens: 80 });
    // Plants: (2 + 4 + 3) / 3 characters × 0.5 tokens per character × 3 plants, against 11 template bytes × 2 tokens per byte.
    expect(input.costs.plants).toEqual({ plantTokens: 4.5, translateTokens: 22 });
    expect(input.costs.arm2.translateReviewPerByte).toBeCloseTo(180 / 50);
  });

  it('judges a plant only in a reviewed batch that was not `cannot`, counting each pool id once', () => {
    const [p1, p2, p3, p4, p5] = pool as [(typeof pool)[number], (typeof pool)[number], (typeof pool)[number], (typeof pool)[number], (typeof pool)[number]];
    const plant = (id: string, caught = false) => ({ type: 'plant', language: 'gn', key: `p.${id}`, id, translation: 't', characters: 1, caught, caughtByCorrection: caught });
    const call = (kind: string) => ({ type: 'call', kind, language: 'gn' });
    const item = (key: string) => ({ type: 'item', language: 'gn', key, words: 1, spans: [] });
    const report = [
      // A first run's batch: p1 missed; resumed, p1 is drawn again under a new synthetic key and caught.
      call('translate'), call('review'), plant(p1.id), item('a.one'),
      call('translate'), call('review'), { ...plant(p1.id, true), key: 'p.again' }, item('a.one'),
      // A failed review: the plant follows no review call.
      call('translate'), plant(p2.id),
      // A review with no item record: no key to read as retried, so not `cannot`.
      call('translate'), call('review'), plant(p5.id),
      // The last batch, partly retried: its lock verdict `cannot` is the retried keys', not the first pass's.
      call('translate'), call('review'), plant(p3.id), plant(p4.id), item('a.two'), item('a.three'),
    ];
    const entry = (row: string) => ({ source: 's', value: 'v', kind: 'model' as const, translator: { row, provider: 'claude', model: 'm' } });
    const verdict = { row: 'max-intelligence', provider: 'claude', model: 'm', value: 'cannot' as const };
    const lock = { entries: { gn: { 'a.one': entry('high-intelligence'), 'a.two': entry('max-intelligence'), 'a.three': entry('high-intelligence') } }, languages: { gn: { keys: 3, failing: 1, verdict } } };
    expect(plantsOf(report, 'gn', pool, lock).map((p) => [p.position, p.judged, p.caught])).toEqual([
      [1, true, true],
      [2, false, false],
      [3, true, false],
      [4, true, false],
      [5, true, false],
    ]);
    // Every key of the last batch retried: a `cannot` batch, its plants unjudged.
    const allRetried = { ...lock, entries: { gn: { ...lock.entries.gn, 'a.three': entry('max-intelligence') } } };
    expect(plantsOf(report, 'gn', pool, allRetried).map((p) => p.judged)).toEqual([true, false, false, false, true]);
  });

  it('proves a `cannot` batch by a one-round first pass in the ledger, or a retry-row `native` verdict on the last', () => {
    const call = (kind: string, plants: number) => ({ type: 'call', kind, language: 'gn', plants });
    const item = (key: string) => ({ type: 'item', language: 'gn', key, words: 1, spans: [] });
    const report = [
      ...[call('translate', 7), call('review', 7), item('a.one')],
      ...[call('translate', 7), call('review', 7), item('a.two')],
      ...[call('translate', 6), call('review', 6), item('a.three'), item('a.four')],
    ];
    const entry = (row: string) => ({ source: 's', value: 'v', kind: 'model' as const, translator: { row, provider: 'claude', model: 'm' } });
    const retried = entry('max-intelligence');
    const entries = { gn: { 'a.one': retried, 'a.two': retried, 'a.three': retried, 'a.four': retried } };
    const log = (kind: string, row: string, plants = 0) => ({ kind, language: 'gn', row, provider: 'claude', model: 'm', outputTokens: 1, plants });
    const retry = [log('translate', 'max-intelligence'), log('review', 'max-intelligence')];
    const ledger = {
      g: {
        calls: 0,
        outputTokens: 0,
        log: [
          // One round, then the whole batch retried: only `cannot` retries it.
          ...[log('translate', 'high-intelligence', 7), log('review', 'high-intelligence', 7), ...retry],
          // A second review round: every key may have failed review.
          ...[log('translate', 'high-intelligence', 7), log('review', 'high-intelligence', 7), log('review', 'high-intelligence'), ...retry],
          // A language-ID retranslation: every key may have been mislabelled.
          ...[log('translate', 'high-intelligence', 6), log('review', 'high-intelligence', 6), log('translate', 'high-intelligence'), log('review', 'high-intelligence'), ...retry],
        ],
      },
    };
    const verdict = (value: 'native' | 'usable') => ({ gn: { keys: 4, failing: 0, verdict: { row: 'max-intelligence', provider: 'claude', model: 'm', value } } });
    const proven = (lock: Parameters<typeof cannotBatches>[2]) => cannotBatches(report, 'gn', lock).map((b) => b.proven);
    expect(proven({ entries, languages: verdict('usable'), ledger })).toEqual([true, false, false]);
    expect(proven({ entries, languages: verdict('native'), ledger })).toEqual([true, false, true]);
    // A ledger whose planted batches do not match the report's in number proves nothing (here the second is missing).
    const short = { g: { ...ledger.g, log: [...ledger.g.log.slice(0, 4), ...ledger.g.log.slice(9)] } };
    expect(proven({ entries, languages: verdict('usable'), ledger: short })).toEqual([false, false, false]);
    // A partly retried batch is not `cannot`.
    expect(cannotBatches(report, 'gn', { entries: { gn: { ...entries.gn, 'a.four': entry('high-intelligence') } }, languages: verdict('usable'), ledger })).toHaveLength(2);
  });

  it('reads a first pass by call kind and order, not review rows, over the language’s planted batches alone', () => {
    const H = 'high-intelligence';
    const X = 'max-intelligence';
    const log = (kind: string, row: string, plants = 0, language = 'gn') => ({ kind, language, row, provider: 'claude', model: 'm', outputTokens: 1, plants });
    const T = (row: string, plants = 0) => log('translate', row, plants);
    const R = (row: string, plants = 0) => log('review', row, plants);
    // PD-129 labels a review with its partner's row. The retry's translate carries the plants here, so a batch's
    // ledger calls must not start at it.
    const retry = [T(X, 7), R(H)];
    const cases: [readonly ReturnType<typeof log>[], boolean][] = [
      [[T(H, 7), R(X, 7), ...retry], true],
      // A second review round: every key may have failed review.
      [[T(H, 7), R(X, 7), R(X), ...retry], false],
      // No review.
      [[T(H, 7), ...retry], false],
      // Two translates before one review.
      [[T(H, 7), T(H), R(X, 7), ...retry], false],
      // Two translates and no review.
      [[T(H, 7), T(H), ...retry], false],
      // No retry translate in the ledger.
      [[T(H, 7), R(X, 7)], false],
    ];
    const call = (kind: string, plants: number) => ({ type: 'call', kind, language: 'gn', plants });
    const item = (key: string) => ({ type: 'item', language: 'gn', key, words: 1, spans: [] });
    // An unplanted batch, retried whole, is not counted.
    const report = [call('translate', 0), call('review', 0), item('u.zero'), ...cases.flatMap((_, i) => [call('translate', 7), call('review', 7), item(`k.${i}`)])];
    const retried = { source: 's', value: 'v', kind: 'model' as const, translator: { row: X, provider: 'claude', model: 'm' } };
    const entries = { gn: Object.fromEntries(['u.zero', ...cases.map((_, i) => `k.${i}`)].map((k) => [k, retried])) };
    const ledger = {
      g: { calls: 0, outputTokens: 0, log: [T(H), R(X), ...cases.flatMap(([calls]) => calls)] },
      // Another language's batch in the same ledger is not one of gn's.
      h: { calls: 0, outputTokens: 0, log: [log('translate', H, 7, 'kk'), log('review', X, 7, 'kk')] },
    };
    // `native` on the default row is the retry's `lower` verdict, not the `cannot` branch's: it proves nothing.
    const languages = { gn: { keys: cases.length + 1, failing: 0, verdict: { row: H, provider: 'claude', model: 'm', value: 'native' as const } } };
    expect(cannotBatches(report, 'gn', { entries, languages, ledger }).map((b) => b.proven)).toEqual(cases.map(([, proven]) => proven));
    // gn's calls split over two go-ahead groups, in order: the groups' order is not a call order, so nothing is proven.
    const split = { ...ledger, g: { ...ledger.g, log: ledger.g.log.slice(0, 6) }, g2: { ...ledger.g, log: ledger.g.log.slice(6) } };
    expect(cannotBatches(report, 'gn', { entries, languages, ledger: split }).map((b) => b.proven)).toEqual(cases.map(() => false));
  });

  it("counts a plant's cost once per pool id, from its last record", () => {
    const root = product();
    const [, p2] = pool as [(typeof pool)[number], (typeof pool)[number]];
    appendFileSync(path.join(root, 'quality-report.jsonl'), `${JSON.stringify({ type: 'plant', language: 'gn', key: 'p.again', id: p2.id, translation: 'x', characters: 11, caught: true, caughtByCorrection: true })}\n`);
    // (11 + 4 + 3) / 3 characters × 0.5 tokens per character × 3 plants; counting p2 twice would give 7.5.
    expect(barInput({ products: [readProduct(root)], pool, template: { 'x.y': { message: 'Hello there', context: '' } } as never }).costs.plants.plantTokens).toBe(9);
  });

  it('prices arm 3 over the template’s units of at least 10 words', () => {
    const words = (n: number): string => Array.from({ length: n }, (_, i) => `word${String(i)}`).join(' ');
    const template = { 'x.nine': { message: words(9), context: '' }, 'x.ten': { message: words(10), context: '' } };
    const arm3 = { scores: [{ items: [], loadSeconds: 60, segmentsPerSecond: 1 }], ranAsRequired: true };
    // One Tier 2–3 language (gn) and one sentence-length unit at 1 segment per second, after a 60 s load: 61 s.
    expect(barInput({ products: [readProduct(product())], pool, template: template as never, arm3 }).costs.arm3.templateWallMinutes).toBeCloseTo(61 / 60, 6);
  });

  it('prefers the passage-level language-ID rate', () => {
    const input = barInput({ products: [readProduct(product())], pool, template: {} as never, lidRates: { gn: 0.25 } });
    expect(input.languages[0]?.lidRate).toBe(0.25);
  });

  it('takes whether the signals pass from step 8’s threshold when given', () => {
    const read = (passes?: Record<string, boolean>) => barInput({ products: [readProduct(product())], pool, template: {} as never, ...(passes === undefined ? {} : { passes }) }).languages[0]?.passesSignals;
    expect([read(), read({ gn: false })]).toEqual([true, false]);
  });

  it('counts a unit an arm still flags as disputed, a flag the retry cleared not at all, and a key the drill disputed once', () => {
    // gn sits under the threshold: 40 keys, 3 failing, 3 disputed (7.5%). Two more disputed keys take it over (5 failing, 12.5%).
    const cellOf = { row: 'high-intelligence', provider: 'claude', model: 'm' };
    const entry = (result: 'pass' | 'disputed') => ({ source: 's', value: 'v', kind: 'model' as const, translator: cellOf, review: { ...cellOf, provider: 'codex', result } });
    const lock = emptyLock();
    lock.languages['gn'] = { keys: 40, failing: 3, disputed: { ...cellOf, count: 3 } };
    lock.entries['gn'] = { 'm.a': entry('pass'), 'm.b': entry('pass'), 'm.c': entry('pass'), 'm.d': entry('disputed') };
    const record = (still: readonly string[]) => {
      const units = ['m.a', 'm.b', 'm.c', 'm.d'].map((key) => ({ key, flagged: true, stillFlagged: still.includes(key) }));
      return [{ languages: { gn: { units, stillFlagged: still.length, of: 33 } } }];
    };
    const effect = (still: readonly string[]) => effectOf([{ en: {}, lock, report: [] }], record(still));
    // a and b flagged again, c cleared by the retry, d flagged again but disputed by the drill already: two keys added.
    expect(effect(['m.a', 'm.b', 'm.d'])).toEqual({ newlyFailed: ['gn'], stillFlagged: { gn: { still: 3, of: 33 } } });
    // b cleared too: one key added, 4 failing, and the language stays under the threshold.
    expect(effect(['m.a', 'm.d']).newlyFailed).toEqual([]);
    expect(effect([]).newlyFailed).toEqual([]);
  });

  it('does not count a language the drill already put over the threshold as newly failed', () => {
    // gn is over before the arm: 40 keys, 5 failing, 5 disputed (12.5%). The arm's flags are recorded and fail it no further.
    const cellOf = { row: 'high-intelligence', provider: 'claude', model: 'm' };
    const lock = emptyLock();
    lock.languages['gn'] = { keys: 40, failing: 5, disputed: { ...cellOf, count: 5 } };
    lock.entries['gn'] = { 'm.a': { source: 's', value: 'v', kind: 'model', translator: cellOf, review: { ...cellOf, provider: 'codex', result: 'pass' } } };
    const records = [{ languages: { gn: { units: [{ key: 'm.a', flagged: true, stillFlagged: true }], stillFlagged: 1, of: 33 } } }];
    expect(effectOf([{ en: {}, lock, report: [] }], records)).toEqual({ newlyFailed: [], stillFlagged: { gn: { still: 1, of: 33 } } });
  });
});
