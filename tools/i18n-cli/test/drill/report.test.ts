/** Step 8's report: the threshold with PD-125's language-ID limb, the distribution, wall time and spend per language. */
import { describe, expect, it } from 'vitest';

import { overThreshold } from '../../src/check/qualify.js';
import { emptyLock } from '../../src/lock/format.js';
import type { LanguageRecord } from '../../src/lock/format.js';
import type { LidRow } from '../../drill/lid-rates.js';
import { distribution, judge, side, signals, spendBy, wallSeconds } from '../../drill/report.js';
import { wilson } from '../../drill/bars.js';
import { NOT_OWN_VARIETY } from '../../drill/native-text.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

const C = { row: RETRY_ROW, provider: 'codex', model: 'm' };
const record = (over: Partial<LanguageRecord> = {}): LanguageRecord => ({ keys: 128, failing: 13, ...over });
const lid = (failed: number, passages: number, counted = true): LidRow => {
  const w = wilson(failed, passages);
  return { tag: 'x', counted, passages, failed, rate: failed / passages, lower: w.lower, upper: w.upper, labels: [] };
};
const own = (baseline: number | null) => ({ baseline, ownVariety: true });

describe('the threshold with the language-ID limb in passages', () => {
  it('proposes a cannot verdict whatever the counts', () => {
    expect(judge(record({ failing: 0, verdict: { ...C, value: 'cannot' } }), 3, undefined, undefined).proposed).toBe(true);
  });

  it('needs 5 failing keys beside a rate', () => {
    expect(judge(record({ failing: 4, disputed: { ...C, count: 64 } }), 3, lid(30, 60), own(0)).proposed).toBe(false);
  });

  it('proposes at 10% disputed, naming the row', () => {
    const j = judge(record({ disputed: { ...C, count: 13 } }), 3, undefined, undefined);
    expect(j.reasons).toEqual([`13 of 128 keys disputed on ${RETRY_ROW} (codex m)`]);
    expect(judge(record({ disputed: { ...C, count: 12 } }), 3, undefined, undefined).proposed).toBe(false);
  });

  it('under a 5% baseline judges the limb as written: 5% of passages', () => {
    expect(judge(record(), 3, lid(3, 60), own(0.01)).proposed).toBe(true);
    expect(judge(record(), 3, lid(2, 60), own(0.01)).proposed).toBe(false);
  });

  it('at or above a 5% baseline proposes only when the Wilson lower bound exceeds it: pcm at 13 of 58 is not', () => {
    expect(wilson(13, 58).lower).toBeLessThan(0.14);
    expect(judge(record(), 3, lid(13, 58), own(0.14)).proposed).toBe(false);
    expect(judge(record(), 3, lid(30, 58), own(0.14)).proposed).toBe(true);
  });

  it('never proposes on language-ID alone without native text in its own variety, and notes it', () => {
    const j = judge(record(), 3, lid(30, 58), { baseline: null, ownVariety: false });
    expect(j.proposed).toBe(false);
    expect(j.notes).toHaveLength(1);
    expect(judge(record({ disputed: { ...C, count: 13 } }), 3, lid(30, 58), { baseline: null, ownVariety: false }).proposed).toBe(true);
  });

  it('never proposes on language-ID alone without a native baseline, and notes it rather than judging it against 0', () => {
    for (const base of [own(null), undefined]) {
      const j = judge(record(), 3, lid(30, 58), base);
      expect([j.proposed, j.notes.length]).toEqual([false, 1]);
      expect(j.notes[0]).toMatch(/native baseline none\): no native baseline, so not proposed on language-ID alone$/);
    }
    expect(judge(record(), 3, lid(2, 60), own(null)).notes).toEqual([]);
  });

  it('takes the languages without native text in their own variety from the editions: step 3\'s kl and nhe', () => {
    expect(NOT_OWN_VARIETY).toEqual(['kl', 'nhe']);
  });

  it('does not count language-ID on Tiers 0–1, nor an uncounted row', () => {
    expect(judge(record(), 1, lid(30, 58), own(0)).proposed).toBe(false);
    expect(judge(record(), 3, lid(30, 58, false), own(0)).proposed).toBe(false);
  });
});

describe('signals and the distribution', () => {
  it('reads each language from its lock beside the key-level threshold', () => {
    const lock = emptyLock();
    lock.languages['gn'] = record({ disputed: { ...C, count: 20 } });
    lock.languages['ace'] = record({ failing: 1 });
    const rows = signals(
      [
        { tag: 'gn', tier: 3, lock },
        { tag: 'ace', tier: 3, lock },
      ],
      [{ ...lid(1, 60), tag: 'ace' }],
      { ace: own(0.01) },
      overThreshold,
    );
    expect(rows.map((r) => [r.tag, r.judgement.proposed, r.keyLevel !== null, r.lid?.failed ?? null])).toEqual([
      ['gn', true, true, null],
      ['ace', false, false, 1],
    ]);
    const d = distribution(rows);
    expect(d.at.find((a) => a.dispute === 0.1 && a.lid === 0.05)?.proposed).toBe(1);
    expect(d.at.find((a) => a.dispute === 0.2 && a.lid === 0.05)?.proposed).toBe(0);
    expect(d.lidRates).toEqual([1 / 60]);
  });
});

describe('wall time and spend per language', () => {
  it('spans each language from its first call to the next language’s, or the exit', () => {
    const t = (s: number): string => new Date(Date.UTC(2026, 9, 5, 0, 0, s)).toISOString();
    const events = [
      { t: t(0), event: 'start' },
      { t: t(1), event: 'reserve', language: 'gn' },
      { t: t(5), event: 'reserve', language: 'gn' },
      { t: t(11), event: 'reserve', language: 'ace' },
      { t: t(20), event: 'exit' },
    ];
    expect(wallSeconds(events)).toEqual({ gn: 10, ace: 9 });
  });

  it('sums a go-ahead’s ledger log by language and row', () => {
    const lock = emptyLock();
    lock.ledger['g'] = {
      calls: 3,
      outputTokens: 60,
      log: [
        { language: 'gn', row: DEFAULT_ROW, outputTokens: 10, inputTokens: 100 },
        { language: 'gn', row: RETRY_ROW, outputTokens: 20 },
        { language: 'gn', row: DEFAULT_ROW, outputTokens: 30, inputTokens: 1 },
      ],
    };
    expect(spendBy(lock, 'g')).toEqual({ gn: { [DEFAULT_ROW]: { calls: 2, outputTokens: 40, inputTokens: 101 }, [RETRY_ROW]: { calls: 1, outputTokens: 20, inputTokens: 0 } } });
  });

  it('reads one side of the both-row comparison over the sample’s units only', () => {
    const lock = emptyLock();
    const entry = (result: 'pass' | 'corrected' | 'disputed') => ({ source: 's', value: 'v', kind: 'model' as const, review: { ...C, result } });
    lock.entries['gn'] = { a: entry('disputed'), b: entry('corrected'), c: entry('disputed') };
    lock.languages['gn'] = record({ verdict: { ...C, value: 'usable' } });
    expect(side(lock, 'gn', ['a', 'b'], { spend: { calls: 2, outputTokens: 9 }, seconds: 3 })).toEqual({
      disputed: 1,
      corrected: 1,
      lidFailedPassages: null,
      lidPassages: null,
      verdict: 'usable',
      calls: 2,
      outputTokens: 9,
      seconds: 3,
    });
  });
});
