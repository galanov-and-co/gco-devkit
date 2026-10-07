/**
 * No formatter throws for any option shape, in any registry language: on the React Native path with the language's
 * data loaded alone, and on the web path for each set a web engine routes through FormatJS.
 *
 * It runs with the engine tests because it takes minutes: every language formats each shape through FormatJS.
 */
import type { Script } from 'node:vm';

import { beforeAll, describe, expect, it } from 'vitest';

import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import { CALLS, bundleWeb, sweepReactNative, sweepWeb } from './option-sweep.ts';
import type { Thrown } from './option-sweep.ts';
import { bundleEntries } from './react-native-alone.ts';

const SWEEP_TIMEOUT_MS = 1_200_000;
const WEB_ENGINES = ['node', 'workerd', 'chromium', 'webkit', 'gecko'] as const;
const codes = LANGUAGES.map((l) => l.code);

const thrownBy = (sweep: (code: string) => Thrown[], over: readonly string[]): Record<string, Thrown[]> =>
  Object.fromEntries(over.map((code) => [code, sweep(code)] as const).filter(([, thrown]) => thrown.length > 0));

describe('the formatters, called with every option shape', () => {
  let entries: Script;
  let web: Script;
  beforeAll(async () => {
    [entries, web] = await Promise.all([bundleEntries(), bundleWeb()]);
  });

  it('are thousands of calls a language', () => {
    expect(CALLS).toBeGreaterThan(5000);
  });

  it(
    'throw in no registry language loaded alone on React Native',
    () => {
      expect(codes).toHaveLength(191);
      expect(thrownBy((code) => sweepReactNative(entries, code), codes)).toEqual({});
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

  // Italian has CLDR's one compact pattern without a digit placeholder, and no web engine routes its numbers.
  it('throw for no Italian number on the web either, were its numbers routed through FormatJS', () => {
    expect(sweepWeb(web, 'it', ['number'])).toEqual([]);
  }, SWEEP_TIMEOUT_MS);
});
