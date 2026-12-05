/**
 * `keptFallback`: a date option set outside `KEPT_DATE_OPTIONS` prints, in a Worker's add-on language in production, a
 * kept set holding every field `dateFields` counts. Here over the sets {@link optionSpace} and {@link everyCombination}
 * build; `test/format-data/kept-dates.integration.test.ts` checks in every add-on language that each kept set prints
 * the fields `dateFields` gives it, and that the shapes products write print every field they ask for that 3.1.0 printed.
 */
import { describe, expect, it } from 'vitest';

import { clockOf, dateFields, isKeptDateShape, keptFallback } from './kept-dates.js';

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
/** The same fields with a four-digit year and a month in words. */
const WORDED: Intl.DateTimeFormatOptions = { ...FIELD_OPTIONS, year: 'numeric', month: 'short' };
/** The same fields with every field in words in its long width. */
const LONG: Intl.DateTimeFormatOptions = { ...FIELD_OPTIONS, era: 'long', weekday: 'long', month: 'long', dayPeriod: 'long' };
const CLOCKS: Intl.DateTimeFormatOptions[] = [
  {},
  { hour12: true },
  { hour12: false },
  { hourCycle: 'h11' },
  { hourCycle: 'h12' },
  { hourCycle: 'h23' },
  { hourCycle: 'h24' },
  { hour12: false, hourCycle: 'h12' },
];
const TWELVE = ['hour12', 'h11', 'h12'];
/** The number of sets in {@link optionSpace}. */
const SPACE = 294_911;

/** Every set of `fields`' fields, the empty one included, on each clock. */
function everyCombination(fields: Intl.DateTimeFormatOptions = FIELD_OPTIONS): Intl.DateTimeFormatOptions[] {
  const entries = Object.entries(fields);
  const sets: Intl.DateTimeFormatOptions[] = [];
  for (let mask = 0; mask < 2 ** entries.length; mask += 1) {
    const fields = Object.fromEntries(entries.filter((_, bit) => (mask & (2 ** bit)) !== 0)) as Intl.DateTimeFormatOptions;
    for (const clock of CLOCKS) sets.push({ ...fields, ...clock });
  }
  return sets;
}

/**
 * Every set of field options but the empty one, each field absent or in each value below, on each of {@link CLOCKS}'
 * first seven where the set asks for an hour (the language's own, `hour12` true and false, `hourCycle` h11, h12, h23
 * and h24), and no style. 36,863 sets without an hour and 36,864 with one on each clock: 294,911.
 * - era, weekday and day period: narrow, short, long;
 * - year: numeric, 2-digit;
 * - month: numeric, 2-digit, narrow, short, long;
 * - day and hour: numeric; minute and second: 2-digit; fractions of a second: 3; zone name: short.
 */
function optionSpace(): Intl.DateTimeFormatOptions[] {
  const words = ['narrow', 'short', 'long'];
  const values: [string, unknown[]][] = [
    ['era', words],
    ['weekday', words],
    ['year', ['numeric', '2-digit']],
    ['month', ['numeric', '2-digit', ...words]],
    ['day', ['numeric']],
    ['dayPeriod', words],
    ['hour', ['numeric']],
    ['minute', ['2-digit']],
    ['second', ['2-digit']],
    ['fractionalSecondDigits', [3]],
    ['timeZoneName', ['short']],
  ];
  let sets: Record<string, unknown>[] = [{}];
  for (const [key, options] of values) sets = sets.flatMap((set) => [set, ...options.map((value) => ({ ...set, [key]: value }))]);
  const clocks = CLOCKS.slice(0, 7);
  return sets.filter((set) => Object.keys(set).length > 0).flatMap((set) => (set['hour'] === undefined ? [set] : clocks.map((clock) => ({ ...set, ...clock }))));
}

describe('keptFallback', () => {
  it('gives every combination of fields, on every clock, a kept set holding each field dateFields counts', () => {
    const sets = everyCombination();
    expect(sets).toHaveLength(2 ** 11 * CLOCKS.length);
    const wrong = sets.flatMap((options) => {
      const kept = keptFallback(options);
      const lacks = [...dateFields(options)].filter((field) => !dateFields(kept).has(field));
      return isKeptDateShape(kept) && lacks.length === 0 ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)} lacks ${lacks.join(', ')}`];
    });
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('keeps the clock asked for, over every combination of fields on every clock: the same hour12 or hourCycle, any 24-hour one, else the 12-hour one; the language’s own without an hour; but a 12-hour one for h11 or h12 beside an era or fractions of a second, and for a day period asked with no hour', () => {
    const wrong = [...everyCombination(), ...everyCombination(WORDED)].flatMap((options) => {
      const kept = keptFallback(options);
      const asked = dateFields(options).has('hour') ? clockOf(options) : 'own';
      const exact = clockOf(kept) === asked;
      // No kept set holds an era or fractional seconds on an h11 or h12 clock: the language's 12-hour one does.
      const twelve = ['h11', 'h12'].includes(asked) && TWELVE.includes(clockOf(kept)) && (options.era !== undefined || options.fractionalSecondDigits !== undefined);
      // A day period asked with no hour takes a kept set printing one on every clock: where none without an hour holds
      // the other fields (a zone name, an era), one with an hour on a 12-hour clock.
      const period = dateFields(options).has('dayPeriod') && !dateFields(options).has('hour') && TWELVE.includes(clockOf(kept));
      return exact || twelve || period ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)}`];
    });
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('sends a day period asked with no hour only to a kept set that prints one on every clock: one with no hour, or its hour on a 12-hour clock, over every combination of fields on every clock', () => {
    const wrong = [...everyCombination(), ...everyCombination(LONG)].flatMap((options) => {
      const asked = dateFields(options);
      if (!asked.has('dayPeriod') || asked.has('hour')) return [];
      const kept = keptFallback(options);
      const printed = dateFields(kept);
      return printed.has('dayPeriod') && (!printed.has('hour') || TWELVE.includes(clockOf(kept))) ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)}`];
    });
    expect(wrong.slice(0, 10)).toEqual([]);
    for (const dayPeriod of ['narrow', 'short', 'long'] as const) {
      expect(keptFallback({ dayPeriod })).toEqual({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', dayPeriod: 'long' });
    }
  });

  it('adds no era, fraction of a second or zone name not asked for, nor a day period not asked for beside an hour on a 24-hour or the language’s own clock, and drops no field dateFields counts, over the 294,911 sets of optionSpace', () => {
    const sets = optionSpace();
    expect(sets).toHaveLength(SPACE);
    const wrong = sets.flatMap((options) => {
      const asked = dateFields(options);
      const kept = keptFallback(options);
      const printed = dateFields(kept);
      const period = asked.has('hour') && !TWELVE.includes(clockOf(options)) && options.dayPeriod === undefined ? ['dayPeriod'] : [];
      const added = ['era', 'fractionalSecond', 'timeZoneName', ...period].filter((field) => printed.has(field) && !asked.has(field));
      const dropped = [...asked].filter((field) => !printed.has(field));
      return added.length + dropped.length === 0 ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)}: +${added.join()} -${dropped.join()}`];
    });
    expect({ count: wrong.length, first: wrong.slice(0, 3) }).toEqual({ count: 0, first: [] });
  }, 60_000);

  it('prints no numeric year as two digits nor a short month as a number, over every combination of fields on every clock', () => {
    const wrong = everyCombination(WORDED).flatMap((options) => {
      const kept = keptFallback(options);
      const year = options.year === undefined || kept.year === 'numeric' || ['full', 'long', 'medium'].includes(kept.dateStyle ?? '');
      const month = options.month === undefined || ['long', 'short'].includes(kept.month ?? '') || ['full', 'long'].includes(kept.dateStyle ?? '');
      return year && month ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)}`];
    });
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('prints no field asked in words narrower than asked, but a long era and a day period on a 12-hour clock, over every combination of fields with each in words long, and short, on every clock', () => {
    const WIDTHS = ['narrow', 'short', 'long'];
    const width = (options: Intl.DateTimeFormatOptions, field: 'weekday' | 'month' | 'era' | 'dayPeriod'): number => {
      // The full date style prints a long weekday and month, and the long style a long month; ak prints the full style's weekday short, wo its month.
      const style = options.dateStyle === 'full' ? field === 'weekday' || field === 'month' : options.dateStyle === 'long' && field === 'month';
      return WIDTHS.indexOf(String(options[field] ?? (style ? 'long' : undefined)));
    };
    const sets = [...everyCombination(LONG), ...everyCombination({ ...LONG, weekday: 'short', month: 'short', dayPeriod: 'short', era: 'short' })];
    const wrong = sets.flatMap((options) => {
      const kept = keptFallback(options);
      const asked = dateFields(options);
      // No kept set holds a long era, nor a day period on a 12-hour clock: a kept set on one prints the clock's AM/PM.
      const twelveHour = TWELVE.includes(clockOf(kept));
      const narrower = (['weekday', 'month', 'era', 'dayPeriod'] as const).filter((field) => {
        if (!asked.has(field) || (field === 'dayPeriod' && twelveHour)) return false;
        return width(kept, field) < (field === 'era' ? Math.min(width(options, field), 1) : width(options, field));
      });
      return narrower.length === 0 ? [] : [`${JSON.stringify(options)} → ${JSON.stringify(kept)}: ${narrower.join(', ')}`];
    });
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('chooses by the clock, then the year’s form and each width in words, then the fewest fields, then the month width or zone name shared', () => {
    const time = { hour: 'numeric', minute: '2-digit', second: '2-digit' } as const;
    // The medium date style shares the short month, but prints a numeric one in some languages.
    expect(keptFallback({ year: 'numeric', month: 'short', day: 'numeric', ...time, hourCycle: 'h11' })).toEqual({ dateStyle: 'long', timeStyle: 'medium', hourCycle: 'h11' });
    expect(keptFallback({ year: 'numeric', month: 'short', day: 'numeric', ...time, hour12: false })).toEqual({ dateStyle: 'long', timeStyle: 'medium', hour12: false });
    expect(keptFallback({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })).toEqual({
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    expect(keptFallback({ weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })).toEqual({ dateStyle: 'full', timeStyle: 'short', hour12: false });
    expect(keptFallback({ year: 'numeric', month: 'long', day: 'numeric', ...time, timeZoneName: 'short' })).toEqual({ dateStyle: 'long', timeStyle: 'long' });
    expect(keptFallback({ ...time, hour12: true })).toEqual({ timeStyle: 'medium', hour12: true });
    expect(keptFallback({ minute: '2-digit' })).toEqual({ hour: 'numeric', minute: '2-digit' });
    expect(keptFallback({ era: 'long', year: 'numeric' })).toEqual({ era: 'short', year: 'numeric', month: 'numeric', day: 'numeric' });
    // A long weekday keeps its width before the fewest fields: { weekday: 'short', day } is narrower.
    expect(keptFallback({ weekday: 'long', day: 'numeric' })).toEqual({ weekday: 'long', month: 'long', day: 'numeric' });
    expect(keptFallback({ hour: 'numeric', minute: '2-digit', second: '2-digit', dayPeriod: 'short' })).toEqual({ hour: 'numeric', minute: '2-digit', second: '2-digit', dayPeriod: 'long' });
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

describe('clockOf', () => {
  it('gives hour12 over hourCycle, as Intl does, and one clock for every 24-hour cycle', () => {
    expect(CLOCKS.map((clock) => clockOf(clock))).toEqual(['own', 'hour12', 'h23', 'h11', 'h12', 'h23', 'h23', 'h23']);
    expect(clockOf({ hour12: true, hourCycle: 'h23' })).toBe('hour12');
  });
});

describe('dateFields', () => {
  it('gives a style its fields, Intl’s default its year, month and day, and a 12-hour hour its day period', () => {
    expect([...dateFields({ dateStyle: 'full', timeStyle: 'long' })].sort()).toEqual(['day', 'hour', 'minute', 'month', 'second', 'timeZoneName', 'weekday', 'year']);
    expect([...dateFields({})].sort()).toEqual(['day', 'month', 'year']);
    expect([...dateFields({ era: 'short', timeZoneName: 'short' })].sort()).toEqual(['day', 'era', 'month', 'timeZoneName', 'year']);
    expect([...dateFields({ hour: 'numeric', hourCycle: 'h12' })].sort()).toEqual(['dayPeriod', 'hour']);
    expect([...dateFields({ hour: 'numeric', hourCycle: 'h23' })]).toEqual(['hour']);
    expect([...dateFields({ hour: 'numeric', hour12: false, hourCycle: 'h12' })]).toEqual(['hour']);
  });

  it('gives a day period asked beside a zone name and another field only where the clock prints one', () => {
    expect([...dateFields({ hour: 'numeric', dayPeriod: 'long', timeZoneName: 'short' })].sort()).toEqual(['hour', 'timeZoneName']);
    expect([...dateFields({ hour: 'numeric', dayPeriod: 'long', timeZoneName: 'short', hour12: true })].sort()).toEqual(['dayPeriod', 'hour', 'timeZoneName']);
    expect([...dateFields({ dayPeriod: 'long', timeZoneName: 'short' })].sort()).toEqual(['dayPeriod', 'timeZoneName']);
  });
});
