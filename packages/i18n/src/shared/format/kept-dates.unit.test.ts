/**
 * `keptFallback` (gco-devkit#854 review, Must Fix 1): a date option set outside `KEPT_DATE_OPTIONS` prints, in a
 * Worker's add-on language in production, a kept set holding every field it asks for. Here over every combination of
 * fields; `test/format-data/kept-dates.integration.test.ts` checks in every add-on language that each kept set prints
 * the fields `dateFields` gives it, and that the review's shapes and others print every field 3.1.0 printed.
 */
import { describe, expect, it } from 'vitest';

import { dateFields, isKeptDateShape, keptFallback } from './kept-dates.js';

/** Each field option, with a value `Intl` accepts. */
const FIELD_OPTIONS: Intl.DateTimeFormatOptions = {
  era: 'long',
  weekday: 'narrow',
  year: '2-digit',
  month: 'narrow',
  day: '2-digit',
  dayPeriod: 'narrow',
  hour: '2-digit',
  minute: 'numeric',
  second: 'numeric',
  fractionalSecondDigits: 2,
  timeZoneName: 'longGeneric',
};
const CLOCKS: Intl.DateTimeFormatOptions[] = [{}, { hour12: true }, { hour12: false }, { hourCycle: 'h11' }, { hourCycle: 'h23' }];

/** Every set of `FIELD_OPTIONS`' fields, the empty one included, on each clock. */
function everyCombination(): Intl.DateTimeFormatOptions[] {
  const entries = Object.entries(FIELD_OPTIONS);
  const sets: Intl.DateTimeFormatOptions[] = [];
  for (let mask = 0; mask < 2 ** entries.length; mask += 1) {
    const fields = Object.fromEntries(entries.filter((_, bit) => (mask & (2 ** bit)) !== 0)) as Intl.DateTimeFormatOptions;
    for (const clock of CLOCKS) sets.push({ ...fields, ...clock });
  }
  return sets;
}

describe('keptFallback', () => {
  it('gives every combination of fields, on every clock, a kept set holding each field it asks for', () => {
    const sets = everyCombination();
    expect(sets).toHaveLength(2 ** 11 * CLOCKS.length);
    const wrong = sets.flatMap((options) => {
      const kept = keptFallback(options);
      const lacks = [...dateFields(options)].filter((field) => !dateFields(kept).has(field));
      return isKeptDateShape(kept) && lacks.length === 0 ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)} lacks ${lacks.join(', ')}`];
    });
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('chooses the kept set with the fewest fields, then the one sharing the month width or zone name', () => {
    const time = { hour: 'numeric', minute: '2-digit', second: '2-digit' } as const;
    expect(keptFallback({ year: 'numeric', month: 'short', day: 'numeric', ...time })).toEqual({ dateStyle: 'medium', timeStyle: 'medium' });
    expect(keptFallback({ year: 'numeric', month: 'long', day: 'numeric', ...time, timeZoneName: 'short' })).toEqual({ dateStyle: 'long', timeStyle: 'long' });
    expect(keptFallback({ ...time, hour12: true })).toEqual({ timeStyle: 'medium', hour12: true });
    expect(keptFallback({ minute: '2-digit' })).toEqual({ hour: 'numeric', minute: '2-digit' });
    expect(keptFallback({ era: 'long', year: 'numeric' })).toEqual({ era: 'short', year: 'numeric', month: 'numeric', day: 'numeric' });
  });

  it('keeps the zone, calendar and numbering system asked for', () => {
    const asked = { minute: '2-digit', timeZone: 'Asia/Bangkok', calendar: 'gregory', numberingSystem: 'latn' } as const;
    expect(keptFallback(asked)).toEqual({ timeZone: 'Asia/Bangkok', calendar: 'gregory', numberingSystem: 'latn', hour: 'numeric', minute: '2-digit' });
  });

  it('returns a set mixing a style with a field as it is, for the formatter to refuse as Intl does', () => {
    const mixed = { dateStyle: 'short', year: 'numeric' } as const;
    expect(keptFallback(mixed)).toBe(mixed);
    expect(() => new Intl.DateTimeFormat('en', mixed)).toThrow(TypeError);
  });
});

describe('dateFields', () => {
  it('gives a style its fields, Intl’s default its year, month and day, and a 12-hour hour its day period', () => {
    expect([...dateFields({ dateStyle: 'full', timeStyle: 'long' })].sort()).toEqual(['day', 'hour', 'minute', 'month', 'second', 'timeZoneName', 'weekday', 'year']);
    expect([...dateFields({})].sort()).toEqual(['day', 'month', 'year']);
    expect([...dateFields({ era: 'short', timeZoneName: 'short' })].sort()).toEqual(['day', 'era', 'month', 'timeZoneName', 'year']);
    expect([...dateFields({ hour: 'numeric', hourCycle: 'h12' })].sort()).toEqual(['dayPeriod', 'hour']);
    expect([...dateFields({ hour: 'numeric', hourCycle: 'h23' })]).toEqual(['hour']);
  });
});
