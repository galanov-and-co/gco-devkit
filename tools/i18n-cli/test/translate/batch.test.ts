import { describe, expect, it } from 'vitest';

import { batches, estimate, outputRatio } from '../../src/translate/batch.js';
import type { Unit } from '../../src/translate/plan.js';

const unit = (key: string, bytes: number): Unit => ({ key, english: { message: 'x'.repeat(bytes), context: 'c' } });
const keys = (b: ReturnType<typeof batches>): string[][] => b.map((x) => x.units.map((u) => u.key));

describe('batches', () => {
  it('one call per language when the whole batch fits the budget', () => {
    const units = [unit('a.1', 10), unit('b.1', 10), unit('a.2', 10)];
    expect(keys(batches(units, { ratio: 1, budget: 100 }))).toEqual([['a.1', 'a.2', 'b.1']]);
  });

  it('splits along features, never splitting one that fits', () => {
    const units = [unit('a.1', 40), unit('a.2', 40), unit('b.1', 30), unit('c.1', 50)];
    const result = batches(units, { ratio: 1, budget: 100 });
    expect(keys(result)).toEqual([['a.1', 'a.2'], ['b.1', 'c.1']]);
    expect(result.map((b) => b.features)).toEqual([['a'], ['b', 'c']]);
  });

  it('splits a feature over the budget alone by key order, each part naming the feature', () => {
    const units = [unit('s.1', 10), unit('big.1', 60), unit('big.2', 60), unit('big.3', 60)];
    const result = batches(units, { ratio: 1, budget: 100 });
    expect(keys(result)).toEqual([['s.1'], ['big.1'], ['big.2'], ['big.3']]);
    expect(result.every((b) => b.units.reduce((n, u) => n + estimate(u.english.message, 1), 0) <= 100)).toBe(true);
  });

  it('prices by UTF-8 bytes and the script ratio, an unmeasured script at three times Latin', () => {
    expect(estimate('é', 1)).toBe(2);
    expect(outputRatio('fr')).toBe(0.62);
    expect(outputRatio('ru')).toBe(0.51);
    expect(outputRatio('hi')).toBe(1.86);
  });
});
