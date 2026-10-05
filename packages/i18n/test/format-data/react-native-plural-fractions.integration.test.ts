/**
 * The `./react-native` entry's operand repair (FormatJS 6.3.15 composes 1.5 as `1.0.5`, drops trailing zeros and
 * rounds in standard notation), swept: in a fresh realm holding the plural and number files of every registry language
 * with plural rules, each selects, cardinal and ordinal, what Node's ICU selects for every sample under each option
 * cell, but where FormatJS's range defect holds.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { hasOtherOnlyPlurals, LANGUAGES } from '../../src/registry/index.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(here, '../../node_modules/.bin/tsx');

const SAMPLES = [
  0, 1, 2, 3, 5, 11, 21, 101, 0.5, 1.5, 2.5, 3.5, 5.5, 10.5, 11.5, 21.5, 100.5, 1000.5, 0.1, 0.01, 0.001, 0.25, 1.05, 1.1,
  1.19, 1.01, 1.25, 2.05, -0.5, -1.5, 1e-7, 0.0015, 0.000015, 1234, 1500, 12_345, 21_000, 123_456, 999_999, 1_500_000,
  1_234_561, 2_500_000.75, 12_345_678,
];

/** Option cells, one per option the operand is rounded by, and one per notation. */
const CELLS: Record<string, Intl.PluralRulesOptions> = {
  default: {},
  'minimumFractionDigits 2': { minimumFractionDigits: 2 },
  'significant digits 3': { minimumSignificantDigits: 3, maximumSignificantDigits: 3 },
  'maximumFractionDigits 10': { maximumFractionDigits: 10 },
  'roundingIncrement 5': { roundingIncrement: 5, minimumFractionDigits: 1, maximumFractionDigits: 1 },
  'roundingMode floor': { roundingMode: 'floor', maximumFractionDigits: 1 },
  'roundingPriority lessPrecision': { roundingPriority: 'lessPrecision', maximumSignificantDigits: 2, maximumFractionDigits: 1 },
  'trailingZeroDisplay stripIfInteger': { trailingZeroDisplay: 'stripIfInteger', minimumFractionDigits: 2 },
  // In standard notation a stripped integer has no point, so FormatJS's string is used; a mantissa is formatted.
  'scientific, stripIfInteger': { notation: 'scientific', trailingZeroDisplay: 'stripIfInteger', minimumFractionDigits: 2 },
  compact: { notation: 'compact' },
  scientific: { notation: 'scientific' },
  engineering: { notation: 'engineering' },
} as Record<string, Intl.PluralRulesOptions>;

/**
 * FormatJS's second defect, not ours to fix: its generated rules test a CLDR integer range (`n % 100 = 11..99`,
 * `n = 0..1`) as an interval, where CLDR's matches integers only, so ar's 11.5 selects many and ak's 0.5 one; ICU
 * selects other. Correcting it here would mean evaluating CLDR's rules ourselves. Keyed `tag type`, each sample listed
 * differs from ICU in some cell and every other sample agrees in every cell: when FormatJS generates integer-only
 * ranges, this goes red, and the entry comes off it.
 */
const SMALL_FRACTIONS = '-0.5 0.000015 0.001 0.0015 0.01 0.1 0.25 0.5 1e-7';
const RANGE_DEFECT: Record<string, string> = {
  'ak c': SMALL_FRACTIONS,
  'ar c': '11.5 21.5 3.5 5.5',
  'be c': '11.5 2.05 2.5 3.5 5.5',
  'bho c': SMALL_FRACTIONS,
  'br c': '3.5',
  'ga c': '3.5 5.5',
  'gd c': '3.5 5.5',
  'ln c': SMALL_FRACTIONS,
  'lt c': '2.05 2.5 3.5 5.5',
  'lv c': '11.5',
  'mg c': SMALL_FRACTIONS,
  'mt c': '11.5 3.5 5.5',
  'ne o': '-1.5 1.01 1.05 1.1 1.19 1.25 1.5 2.05 2.5 3.5',
  'nso c': SMALL_FRACTIONS,
  'pa c': SMALL_FRACTIONS,
  'pa-Arab c': SMALL_FRACTIONS,
  'ti c': SMALL_FRACTIONS,
};
const exempt = new Set(Object.entries(RANGE_DEFECT).flatMap(([key, samples]) => samples.split(' ').map((sample) => `${key} ${sample}`)));

it('selects on the ./react-native entry what Node’s ICU does, in every cell, but where the range defect holds', () => {
  const tags = LANGUAGES.map((language) => language.code).filter((tag) => !hasOtherOnlyPlurals(tag));
  const cells = Object.values(CELLS);
  const printed = JSON.parse(
    execFileSync(TSX, [path.join(here, 'react-native-plural-realm.ts'), JSON.stringify({ tags, samples: SAMPLES, cells })], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  ) as Record<string, Record<Intl.PluralRuleType, string[]>>[];
  // ICU must hold each language's own rules, or agreeing with it proves nothing.
  expect(tags.filter((tag) => new Intl.Locale(new Intl.PluralRules(tag).resolvedOptions().locale).language !== new Intl.Locale(tag).language)).toEqual([]);
  expect(tags.length).toBe(151);
  const differing = new Set<string>();
  const unexpected = Object.keys(CELLS).flatMap((name, cell) =>
    tags.flatMap((tag) =>
      (['cardinal', 'ordinal'] as const).flatMap((type) => {
        const icu = new Intl.PluralRules(tag, { ...cells[cell], type });
        return SAMPLES.flatMap((n, index) => {
          if (printed[cell]?.[tag]?.[type]?.[index] === icu.select(n)) return [];
          const key = `${tag} ${type[0]} ${n}`;
          differing.add(key);
          return exempt.has(key) ? [] : [`${name}: ${key}`];
        });
      }),
    ),
  );
  expect(unexpected).toEqual([]);
  expect([...exempt].filter((key) => !differing.has(key))).toEqual([]);
}, WALK_TIMEOUT_MS);
