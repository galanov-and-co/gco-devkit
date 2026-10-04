import { describe, expect, it } from 'vitest';

import { emptyLock } from '../../../src/lock/format.js';
import type { Lock } from '../../../src/lock/format.js';
import type { ReviewItem, ReviewRequest } from '../../../src/translate/client.js';
import { errorScore, parseSpans, recordSpans, wordsOf } from '../../../src/translate/quality/error-report.js';
import { readJson, runCheck } from '../../helpers.js';
import { OPUS } from '../prompts.js';
import { both, lockOf, runOn, synced } from './setup.js';

const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const item = (key: string, english: string, translation: string): ReviewItem => ({ key, english, context: 'c', translation });
const reply = (answers: readonly { key: string; errors: unknown }[]): string => JSON.stringify({ verdict: { value: 'native' }, items: answers.map((a) => ({ ...a, result: 'pass' })) });

/** A lock whose `uz` entry for `key` was translated on `OPUS`. */
function lockWith(keys: readonly string[]): Lock {
  const lock = emptyLock();
  lock.entries['uz'] = Object.fromEntries(keys.map((k) => [k, { source: 's', value: 'v', kind: 'model' as const, translator: { row: OPUS.row, provider: OPUS.provider, model: OPUS.model } }]));
  return lock;
}

describe('error reports: spans', () => {
  it('keeps a span that is in the translation, or empty for an omission; drops and counts the rest', () => {
    const items = [item('a', 'Hello', 'Salom dunyo'), item('b', 'Bye', 'Xayr')];
    const errors = [
      { severity: 'major', category: 'accuracy', span: 'dunyo' },
      { severity: 'minor', category: 'locale convention', span: '' },
      { severity: 'major', category: 'accuracy', span: 'not in it' },
      { severity: 'fatal', category: 'accuracy', span: 'Salom' },
      { severity: 'minor', category: 'grammar', span: 'Salom' },
      'a string',
    ];
    const parsed = parseSpans(reply([{ key: 'a', errors }, { key: 'b', errors: 'none' }]), items);
    expect(parsed.byKey.get('a')).toEqual(errors.slice(0, 2));
    expect(parsed.malformed).toBe(5);
    expect(parsed.characters).toBe([...JSON.stringify(errors)].length + [...JSON.stringify('none')].length);
  });

  it('counts English words on the text a reader sees: an argument one word, a plural on its other branch, tags dropped', () => {
    expect(wordsOf('Hello, {name}!')).toBe(2);
    expect(wordsOf('{count, plural, one {# story} other {# stories}}')).toBe(2);
    expect(wordsOf('Read the <link>terms</link> before you start.')).toBe(6);
  });
});

describe('error reports: the score', () => {
  it('one minor, one major and one critical span over 100 English words score 16', () => {
    const lock = lockWith(['a']);
    const items = [item('a', words(100), 'abc def ghi')];
    const errors = [
      { severity: 'minor', category: 'style', span: 'abc' },
      { severity: 'major', category: 'accuracy', span: 'def' },
      { severity: 'critical', category: 'accuracy', span: 'ghi' },
    ];
    recordSpans(lock, 'uz', { cell: OPUS, items, spans: parseSpans(reply([{ key: 'a', errors }]), items) });
    expect(errorScore(lock, 'uz')).toMatchObject({ points: 16, words: 100, score: 16 });
    expect(lock.languages['uz']?.['error-reports']).toEqual([{ row: OPUS.row, provider: OPUS.provider, model: OPUS.model, points: 16, words: 100, minor: 1, major: 1, critical: 1 }]);
  });

  it('an answer with no span list, or no answer, is one malformed list, and that item\'s words stay out of the totals', () => {
    const lock = lockWith(['a', 'b', 'c']);
    const items = [item('a', words(10), 'abc'), item('b', words(20), 'def'), item('c', words(40), 'ghi')];
    const text = JSON.stringify({ verdict: { value: 'native' }, items: [{ key: 'a', result: 'pass', errors: [] }, { key: 'b', result: 'pass' }] });
    const parsed = parseSpans(text, items);
    expect(parsed.malformed).toBe(2);
    expect([...parsed.byKey.keys()]).toEqual(['a']);
    expect(parsed.characters).toBe(2);
    const written: unknown[] = [];
    recordSpans(lock, 'uz', { cell: OPUS, items, spans: parsed, report: { write: (record) => void written.push(record) } });
    expect(errorScore(lock, 'uz')).toMatchObject({ points: 0, words: 10 });
    expect(written).toEqual([
      { type: 'item', language: 'uz', key: 'a', words: 10, spans: [] },
      { type: 'item', language: 'uz', key: 'b', words: 20, spans: null },
      { type: 'item', language: 'uz', key: 'c', words: 40, spans: null },
    ]);
  });

  it('two runs of 100 English words each, with 16 and 0 points, read 8 over 200 words', () => {
    const lock = lockWith(['a', 'b']);
    const first = [item('a', words(100), 'abc def ghi')];
    const errors = [
      { severity: 'minor', category: 'style', span: 'abc' },
      { severity: 'major', category: 'accuracy', span: 'def' },
      { severity: 'critical', category: 'accuracy', span: 'ghi' },
    ];
    recordSpans(lock, 'uz', { cell: OPUS, items: first, spans: parseSpans(reply([{ key: 'a', errors }]), first) });
    const second = [item('b', words(100), 'xyz')];
    recordSpans(lock, 'uz', { cell: OPUS, items: second, spans: parseSpans(reply([{ key: 'b', errors: [] }]), second) });
    expect(errorScore(lock, 'uz')).toMatchObject({ points: 16, words: 200, score: 8 });
  });
});

const minor = { severity: 'minor', category: 'style', span: '' };
const critical = { severity: 'critical', category: 'accuracy', span: '' };

/**
 * A reviewer whose first review (the one asking for spans) puts one minor span on each item and corrects
 * `home.title`, so it is reviewed again; the re-review passes it, with a critical span when `loud`.
 */
const spanning = (loud: boolean) => (reviewed: ReviewItem, request: ReviewRequest) =>
  request.spans === true
    ? reviewed.key === 'home.title'
      ? { key: reviewed.key, result: 'corrected' as const, message: reviewed.translation, reason: 'stiff', errors: [minor] }
      : { key: reviewed.key, result: 'pass' as const, errors: [minor] }
    : { key: reviewed.key, result: 'pass' as const, ...(loud ? { errors: [critical] } : {}) };

/** The qualification records without the error-report totals. */
const signals = (lock: Lock) => Object.fromEntries(Object.entries(lock.languages).map(([tag, { ['error-reports']: _totals, ...record }]) => [tag, record]));

describe('error reports: in a run', () => {
  it('a re-review\'s spans leave the score unchanged', async () => {
    const quiet = await runOn(synced(), { review: spanning(false) }, { quality: both(), only: ['uz'] });
    const loud = await runOn(synced(), { review: spanning(true) }, { quality: both(), only: ['uz'] });
    const reviews = loud.client.requests.filter((r): r is ReviewRequest => r.kind === 'review');
    expect(reviews.map((r) => r.spans === true)).toEqual([true, false]);
    expect(errorScore(lockOf(loud.root), 'uz')).toEqual(errorScore(lockOf(quiet.root), 'uz'));
    expect(errorScore(lockOf(loud.root), 'uz')).toMatchObject({ points: 5 });
  });

  it('a span that is not in the translation is dropped and counted as malformed in the run\'s result', async () => {
    const review = (reviewed: ReviewItem) => ({ key: reviewed.key, result: 'pass' as const, errors: [{ ...critical, span: 'nowhere in it' }] });
    const { root, result } = await runOn(synced(), { review }, { quality: both(), only: ['uz'] });
    expect(result.languages['uz']?.errorReports).toMatchObject({ malformed: 5, score: { points: 0 } });
    expect(errorScore(lockOf(root), 'uz')).toMatchObject({ points: 0 });
  });

  it('a reviewer that returns no span list is counted malformed on every item and adds no words: no error-free score', async () => {
    const review = (reviewed: ReviewItem) => ({ key: reviewed.key, result: 'pass' as const });
    const { root, result } = await runOn(synced(), { review }, { quality: both(), only: ['uz'] });
    expect(result.languages['uz']?.errorReports).toMatchObject({ malformed: 5, score: { points: 0, words: 0, score: null } });
    expect(errorScore(lockOf(root), 'uz')).toMatchObject({ points: 0, words: 0, score: null });
  });

  it('the worst score and a zero catch rate feed nothing: check passes and the signals and verdicts are the check-free run\'s', async () => {
    const free = await runOn(synced());
    const root = synced();
    const known = new Set(Object.keys(readJson(root, 'i18n/en.json')));
    const review = (reviewed: ReviewItem) =>
      known.has(reviewed.key) ? { key: reviewed.key, result: 'pass' as const, errors: Array<typeof critical>(20).fill(critical) } : { key: reviewed.key, result: 'pass' as const };
    const { result } = await runOn(root, { review }, { quality: both() });
    for (const tag of ['ace', 'gn']) expect(result.languages[tag]?.plants?.run).toMatchObject({ caught: 0, missed: 3 });
    expect(errorScore(lockOf(root), 'gn')?.score).toBeGreaterThan(1000);
    expect(runCheck(root)).toEqual([]);
    expect(signals(lockOf(root))).toEqual(signals(lockOf(free.root)));
  });
});
