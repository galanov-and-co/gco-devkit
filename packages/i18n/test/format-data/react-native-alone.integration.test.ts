/**
 * Every registry language formats on a mobile app's cold start in it: with the `./react-native` entry and that
 * language's FormatJS data alone, no formatter throws, and each prints what it prints in a session that started in
 * English, and what it prints with all the data of the locales its sets format as (`kbd`'s relative time is `ru`'s:
 * `через 1 день`, by `ru`'s plural rules).
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { readPayload } from '../../src/build/format-data.ts';
import { pluralLookupPath } from '../../src/build/mobile-data.ts';
import { DATA_SETS, LANGUAGES, resolveFormatLocale } from '../../src/registry/index.ts';
import { localeChain } from '../../src/shared/format-data.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { bundleEntries, printIn, startIn } from './react-native-alone.ts';
import type { Printed, Registered } from './react-native-alone.ts';
import type { Script } from 'node:vm';

const codes = LANGUAGES.map((language) => language.code);

describe('the ./react-native entry with one language’s data loaded alone', () => {
  let entries: Script;
  const alone = new Map<string, Printed>();
  const registered = new Map<string, Registered>();
  beforeAll(async () => {
    entries = await bundleEntries();
    for (const code of codes) {
      const started = startIn(entries, code);
      alone.set(code, started.printed);
      registered.set(code, started.registered);
    }
  }, WALK_TIMEOUT_MS);

  it('holds, in each language’s realm, the data of that language, of the locales its sets format as, and root’s plural rules', () => {
    const language = (tag: string): string => tag.split('-')[0] as string;
    const foreign = codes.flatMap((code) => {
      const own = [code, ...DATA_SETS.map((set) => resolveFormatLocale(code, set))].flatMap((tag) => [...localeChain(tag), ...pluralLookupPath(tag)]);
      const allowed = new Set([...own.map(language), 'und']);
      return Object.entries(registered.get(code) as Registered).flatMap(([api, locales]) =>
        locales.filter((locale) => !allowed.has(language(locale))).map((locale) => `${code} ${api}: ${locale}`),
      );
    });
    expect(foreign).toEqual([]);
    // Not vacuous: every realm holds number data, the realms differ, and each holds root's plural rules.
    expect([...registered.values()].filter((held) => held.NumberFormat.length === 0)).toEqual([]);
    expect(new Set([...registered.values()].map((held) => held.NumberFormat.join(' '))).size).toBeGreaterThan(100);
    expect([...registered.values()].filter((held) => !held.PluralRules.includes('und'))).toEqual([]);
  });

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

  it('names US dollars in every language: by the language’s name for them, or by the code where its data has none', () => {
    type Payload = { data: { currencies: Record<string, { displayName: Record<string, string> }> } };
    const letters = (text: string): string => (text.match(/\p{L}+/gu) ?? []).join(' ');
    const nameless = codes.filter((code) => {
      const [payload] = readPayload('number', resolveFormatLocale(code, 'number')) as Payload[];
      return Object.keys(payload?.data.currencies['USD']?.displayName ?? {}).length === 0;
    });
    // FormatJS's data has a symbol and no name for USD in 18 registry languages (haw: `3.00 USD`).
    expect(nameless.length).toBeGreaterThan(10);
    expect(nameless.filter((code) => letters(alone.get(code)?.currencyName ?? '') !== 'USD')).toEqual([]);
    const named = codes.filter((code) => !nameless.includes(code));
    expect(named.filter((code) => ['', 'USD'].includes(letters(alone.get(code)?.currencyName ?? '')))).toEqual([]);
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
