/**
 * No formatter throws for any option shape, in any registry language: on the React Native path with the language's
 * data loaded alone, and on the web path for each set a web engine routes through FormatJS. One language and shape
 * is the exception, pinned here: FormatJS cannot print Italian's thousand in long compact notation.
 *
 * It runs with the engine tests because it takes minutes: every language formats each shape through FormatJS.
 */
import type { Script } from 'node:vm';

import { beforeAll, describe, expect, it } from 'vitest';

import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import { CALLS, NUMBER_OPTIONS, bundleWeb, sweepReactNative, sweepWeb } from './option-sweep.ts';
import type { Thrown } from './option-sweep.ts';
import { bundleEntries } from './react-native-alone.ts';

const SWEEP_TIMEOUT_MS = 1_200_000;
const WEB_ENGINES = ['node', 'workerd', 'chromium', 'webkit', 'gecko'] as const;
const codes = LANGUAGES.map((l) => l.code);

/**
 * CLDR's Italian pattern for one thousand in long compact notation is the word `mille`, with no digit placeholder,
 * and FormatJS's `NumberFormat` (9.4.3) reads the placeholder of every pattern: it throws for a number that rounds
 * to one thousand, where ICU prints `mille`. The pattern serves every style but percent at this value (percent
 * multiplies it out of the thousands) and a currency shown by symbol or code, which has patterns of its own. No
 * other registry language's data has such a pattern.
 */
const ITALIAN_THOUSAND: Thrown[] = NUMBER_OPTIONS.filter(
  (o) => o['compactDisplay'] === 'long' && o['style'] !== 'percent' && (o['style'] !== 'currency' || o['currencyDisplay'] === 'name'),
).map((options) => ({
  formatter: 'formatNumber',
  options: JSON.stringify(options),
  value: '1000',
  error: "TypeError: Cannot read properties of null (reading '0')",
}));

const thrownBy = (sweep: (code: string) => Thrown[], over: readonly string[]): Record<string, Thrown[]> =>
  Object.fromEntries(over.map((code) => [code, sweep(code)] as const).filter(([, thrown]) => thrown.length > 0));

describe('the formatters, called with every option shape', () => {
  let entries: Script;
  let web: Script;
  beforeAll(async () => {
    [entries, web] = await Promise.all([bundleEntries(), bundleWeb()]);
  });

  it('pins the exception at 25 shapes of thousands of calls a language', () => {
    expect(ITALIAN_THOUSAND).toHaveLength(25);
    expect(CALLS).toBeGreaterThan(5000);
  });

  it(
    'throw in no registry language loaded alone on React Native, but for Italian’s long compact thousand',
    () => {
      expect(codes).toHaveLength(191);
      expect(thrownBy((code) => sweepReactNative(entries, code), codes)).toEqual({ it: ITALIAN_THOUSAND });
    },
    SWEEP_TIMEOUT_MS,
  );

  it(
    'throw in no language on the web, with the sets any web engine routes through FormatJS registered',
    () => {
      const routed = codes
        .map((code) => [code, FORMAT_DATA_SETS.filter((set) => WEB_ENGINES.some((engine) => formatDataSets(code, engine).includes(set)))] as const)
        .filter(([, sets]) => sets.length > 0);
      const sets = Object.fromEntries(routed);
      // 128 languages route a set through FormatJS in some web engine; Italian's numbers in none.
      expect(routed.length).toBeGreaterThan(120);
      expect(sets['it']).toBeUndefined();
      expect(thrownBy((code) => sweepWeb(web, code, sets[code] ?? []), Object.keys(sets))).toEqual({});
    },
    SWEEP_TIMEOUT_MS,
  );

  it('would throw on the web the same for Italian, were its numbers routed through FormatJS', () => {
    expect(sweepWeb(web, 'it', ['number'])).toEqual(ITALIAN_THOUSAND);
  }, SWEEP_TIMEOUT_MS);
});
