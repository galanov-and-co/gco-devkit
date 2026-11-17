import { describe, expect, it } from 'vitest';

import { closed, overThreshold, remedy } from '../src/check/qualify.js';
import type { LanguageRecord } from '../src/lock/format.js';

const cell = { row: 'balanced', provider: 'fake', model: 'fake-1' };
const lid = (failed: number) => ({ ...cell, failed });
const disputed = (count: number) => ({ ...cell, count });

describe('the qualification threshold: at least 5 failing keys and (LID >= 5% or disputed >= 10%), or "cannot"', () => {
  it('qualifies on disputed >= 10% alone, naming the row', () => {
    const record: LanguageRecord = { keys: 100, failing: 10, disputed: disputed(10) };
    expect(overThreshold(record)).toBe('10 failing keys: 10 of 100 keys disputed on balanced (fake fake-1)');
  });

  it('does not qualify with 4 failing keys, whatever the signals', () => {
    expect(overThreshold({ keys: 100, failing: 4, lid: lid(5), disputed: disputed(10) })).toBeUndefined();
    expect(overThreshold({ keys: 100, failing: 5, lid: lid(5) })).toBe(
      '5 failing keys: 5 of 100 keys fail language-ID on balanced (fake fake-1)',
    );
  });

  it('qualifies at exactly 5% language-ID failures, not below', () => {
    expect(overThreshold({ keys: 100, failing: 5, lid: lid(5) })).toBeDefined();
    expect(overThreshold({ keys: 100, failing: 5, lid: lid(4) })).toBeUndefined();
  });

  it('qualifies at exactly 10% disputed, not below', () => {
    expect(overThreshold({ keys: 100, failing: 10, disputed: disputed(10) })).toBeDefined();
    expect(overThreshold({ keys: 100, failing: 9, disputed: disputed(9) })).toBeUndefined();
  });

  it('names both signals when both are over', () => {
    expect(overThreshold({ keys: 100, failing: 12, lid: lid(6), disputed: disputed(11) })).toBe(
      '12 failing keys: 6 of 100 keys fail language-ID on balanced (fake fake-1); 11 of 100 keys disputed on balanced (fake fake-1)',
    );
  });

  it('qualifies on a "cannot" verdict with no failing keys; not on an empty record', () => {
    const verdict = { ...cell, value: 'cannot' as const, reason: 'no written standard' };
    expect(overThreshold({ keys: 0, failing: 0, verdict })).toBe('a "cannot" verdict from balanced (fake fake-1): no written standard');
    expect(overThreshold({ keys: 0, failing: 0 })).toBeUndefined();
  });

  it('remedy: names --retry-disputed only where a retry can bring the language back under', () => {
    const omit = 'omit os in .gco.spec.json.';
    const retry = 'translate its disputed keys again (gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --only os --retry-disputed)';
    const cannot = { ...cell, value: 'cannot' as const, reason: 'no written standard' };
    // The disputed share alone is over.
    expect(remedy('os', { keys: 19, failing: 17, disputed: disputed(17) })).toBe(`${retry}, or ${omit}`);
    // After "cannot" --retry-disputed skips the language, whatever is disputed: omit it, or reword and judge it whole.
    const whole = 'omit os in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo os.';
    expect(remedy('os', { keys: 19, failing: 17, disputed: disputed(17), verdict: cannot })).toBe(whole);
    expect(remedy('os', { keys: 0, failing: 0, verdict: cannot })).toBe(whole);
    // Language-ID alone, or too few failing keys for the share to count.
    expect(remedy('os', { keys: 100, failing: 6, lid: lid(6) })).toBe(omit);
    expect(remedy('os', { keys: 100, failing: 6, lid: lid(6), disputed: disputed(9) })).toBe(omit);
    // Both over: a retry passing every disputed key can still leave the language-ID share over.
    expect(remedy('os', { keys: 100, failing: 16, lid: lid(6), disputed: disputed(10) })).toBe(
      `${retry}; the keys that fail language-ID only are not translated again by it and can keep it over, and then ${omit}`,
    );
  });

  it('closed: one sentence end, whatever the reading ends with', () => {
    const cases: [string, string][] = [
      ['thin data', 'thin data.'],
      ['thin data.', 'thin data.'],
      ['thin data 。', 'thin data 。'],
      ['thin data！', 'thin data！'],
      ['thin data.»', 'thin data.»'],
      // A closing quote or bracket with no sentence end inside takes the full stop after it.
      ['«thin data»', '«thin data».'],
      ['thin (very)', 'thin (very).'],
      // A trailing mark that ends no sentence is dropped for the full stop.
      ['thin data:', 'thin data.'],
      ['thin data;', 'thin data.'],
      ['thin data,', 'thin data.'],
      ['thin data —', 'thin data.'],
      ['thin data: ;', 'thin data.'],
      [' thin data \n', 'thin data.'],
    ];
    for (const [reading, end] of cases) expect(closed(reading), JSON.stringify(reading)).toBe(end);
  });
});
