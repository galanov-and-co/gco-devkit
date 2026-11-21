/**
 * Scope "cron": repeating tasks on five-field UTC cron expressions, parsed by `cron-parser` inside workerd, with `H`
 * seeded per object, task and ref. The first block is V10: the parser and its `luxon` dependency load and run in
 * workerd, the same seed gives the same time on every parse, and a six-field expression is refused.
 */
import { describe, expect, it } from 'vitest';

import { hashSeed, nextMatch } from '../src/cron.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A Sunday at midnight UTC, on no cron match boundary but the obvious ones. */
const START = Date.UTC(2030, 0, 6, 0, 0, 0);

/** The next `count` matches after `after`, each taken from a fresh parse after the previous one. */
function matches(expression: string, seed: string, after: number, count: number): number[] {
  const found: number[] = [];
  let from = after;
  for (let index = 0; index < count; index++) {
    from = nextMatch(expression, seed, from);
    found.push(from);
  }
  return found;
}

function minuteOf(time: number): number {
  return new Date(time).getUTCMinutes();
}

const SEED = hashSeed('a'.repeat(64), 'digest', 'user-1');

describe('cron: V10', () => {
  it('parses in workerd: the next match of a plain expression is the next minute that matches, in UTC', () => {
    expect(nextMatch('30 3 * * *', SEED, START)).toBe(START + 3 * HOUR + 30 * MINUTE);
    expect(nextMatch('* * * * *', SEED, START)).toBe(START + MINUTE);
  });

  it('gives the next match strictly after the time it is given, even when that time is a match', () => {
    const atMatch = START + 3 * HOUR + 30 * MINUTE;
    expect(nextMatch('30 3 * * *', SEED, atMatch)).toBe(atMatch + DAY);
    expect(nextMatch('30 3 * * *', SEED, atMatch - 1)).toBe(atMatch);
  });

  it('gives `H` the same value on every parse with the same seed', () => {
    const first = nextMatch('H * * * *', SEED, START);
    for (let parse = 0; parse < 5; parse++) {
      expect(nextMatch('H * * * *', SEED, START)).toBe(first);
    }
  });

  it('gives `H` different values across seeds', () => {
    const minutes = new Set(
      Array.from({ length: 20 }, (_, index) =>
        minuteOf(nextMatch('H * * * *', hashSeed(`object-${String(index)}`, 'digest', ''), START)),
      ),
    );
    expect(minutes.size).toBeGreaterThan(1);
  });

  it('refuses a six-field expression, one with a seconds field', () => {
    expect(() => nextMatch('0 * * * * *', SEED, START)).toThrow(TypeError);
    expect(() => nextMatch('0 * * * * *', SEED, START)).toThrow(/five fields/);
  });
});
