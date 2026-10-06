/**
 * Every registry language formats on a mobile app's cold start in it: with the `./react-native` entry and that
 * language's FormatJS data alone, no formatter throws, and each prints what it prints in a session that started in
 * English, and what it prints with all the data of the locales its sets format as (`kbd`'s relative time is `ru`'s:
 * `через 1 день`, by `ru`'s plural rules).
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { DATA_SETS, LANGUAGES, resolveFormatLocale } from '../../src/registry/index.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { bundleEntries, printIn } from './react-native-alone.ts';
import type { Printed } from './react-native-alone.ts';
import type { Script } from 'node:vm';

const codes = LANGUAGES.map((language) => language.code);

describe('the ./react-native entry with one language’s data loaded alone', () => {
  let entries: Script;
  const alone = new Map<string, Printed>();
  beforeAll(async () => {
    entries = await bundleEntries();
    for (const code of codes) alone.set(code, printIn(entries, code));
  }, WALK_TIMEOUT_MS);

  it('walks every registry language, each in a realm whose formatters are FormatJS’s', () => {
    expect(alone.size).toBe(codes.length);
    expect(codes.length).toBeGreaterThan(100);
    expect(new Set([...alone.values()].map((printed) => printed.polyfilled))).toEqual(
      new Set(['PluralRules NumberFormat DateTimeFormat RelativeTimeFormat ListFormat']),
    );
  });

  it('throws in no formatter and passes the capability assertion', () => {
    const threw = [...alone].flatMap(([code, printed]) =>
      Object.entries(printed)
        .filter(([, out]) => out.startsWith('(threw'))
        .map(([call, out]) => `${code} ${call}: ${out}`),
    );
    expect(threw).toEqual([]);
    expect([...alone].filter(([, printed]) => printed.asserted !== 'passes')).toEqual([]);
  });

  it('names US dollars in every language: by the language’s name for them, or by the code where CLDR has none', () => {
    const blank = [...alone].filter(([, printed]) => printed.currencyName.trim() !== printed.currencyName);
    expect(blank).toEqual([]);
  });

  it.each([
    ['English’s data', (): string[] => ['en']],
    ['the data of the locales its sets format as', (code: string): string[] => [...new Set(DATA_SETS.map((set) => resolveFormatLocale(code, set)))]],
  ])('prints the same after %s was registered first', (_, first) => {
    const moved = codes.flatMap((code) => {
      const after = printIn(entries, code, first(code));
      const before = alone.get(code) as Printed;
      return (Object.keys(before) as (keyof Printed)[])
        .filter((call) => before[call] !== after[call])
        .map((call) => `${code} ${call}: alone ${before[call]}, after ${first(code).join(' ')} ${after[call]}`);
    });
    expect(moved).toEqual([]);
  }, WALK_TIMEOUT_MS);
});
