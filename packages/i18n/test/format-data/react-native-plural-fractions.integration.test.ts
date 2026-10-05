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
  0, 1, 2, 3, 5, 11, 21, 101, 0.5, 1.5, 2.5, 3.5, 5.5, 10.5, 11.5, 21.5, 100.5, 1000.5, 0.1, 0.01,
  0.001, 0.25, 1.05, 1.1, 1.19, 1.01, 1.25, 2.05, -0.5, -1.5, 1e-7, 0.0015, 0.000015, 1234, 1500,
  12_345, 21_000, 123_456, 999_999, 1_500_000, 1_234_561, 2_500_000.75, 12_345_678,
];

/** Option cells, one per option the operand is rounded by, and one per notation. */
const CELLS: Record<string, Intl.PluralRulesOptions> = {
  default: {},
  'minimumFractionDigits 2': { minimumFractionDigits: 2 },
  'significant digits 3': { minimumSignificantDigits: 3, maximumSignificantDigits: 3 },
  'maximumFractionDigits 10': { maximumFractionDigits: 10 },
  'roundingIncrement 5': {
    roundingIncrement: 5,
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  },
  'roundingMode floor': { roundingMode: 'floor', maximumFractionDigits: 1 },
  'roundingPriority lessPrecision': {
    roundingPriority: 'lessPrecision',
    maximumSignificantDigits: 2,
    maximumFractionDigits: 1,
  },
  'trailingZeroDisplay stripIfInteger': {
    trailingZeroDisplay: 'stripIfInteger',
    minimumFractionDigits: 2,
  },
  // In standard notation a stripped integer has no point, so FormatJS's string is used; a mantissa is formatted.
  'scientific, stripIfInteger': {
    notation: 'scientific',
    trailingZeroDisplay: 'stripIfInteger',
    minimumFractionDigits: 2,
  },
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
const exempt = new Set(
  Object.entries(RANGE_DEFECT).flatMap(([key, samples]) =>
    samples.split(' ').map((sample) => `${key} ${sample}`),
  ),
);

type Selections = Record<string, Record<Intl.PluralRuleType, string[]>>;
const TAGS = LANGUAGES.map((language) => language.code).filter((tag) => !hasOtherOnlyPlurals(tag));

/** Each cell's selections on the entry and by FormatJS's own class, in a fresh realm. */
function realm(
  cells: Intl.PluralRulesOptions[],
  numberData?: string[],
): { entry: Selections; plain: Selections }[] {
  const input = JSON.stringify({ tags: TAGS, samples: SAMPLES, cells, numberData });
  return JSON.parse(
    execFileSync(TSX, [path.join(here, 'react-native-plural-realm.ts'), input], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  ) as { entry: Selections; plain: Selections }[];
}

/** Every `[cell name, tag type sample, entry, plain, ICU]` where the entry differs from Node's ICU. */
function differences(
  names: string[],
  cells: Intl.PluralRulesOptions[],
  printed: ReturnType<typeof realm>,
): string[][] {
  return names.flatMap((name, cell) =>
    TAGS.flatMap((tag) =>
      (['cardinal', 'ordinal'] as const).flatMap((type) => {
        const icu = new Intl.PluralRules(tag, { ...cells[cell], type });
        return SAMPLES.flatMap((n, index) => {
          const [entry, plain] = [
            printed[cell]?.entry[tag]?.[type]?.[index],
            printed[cell]?.plain[tag]?.[type]?.[index],
          ];
          const rule = icu.select(n);
          return entry === rule
            ? []
            : [[name, `${tag} ${type[0]} ${n}`, String(entry), String(plain), rule]];
        });
      }),
    ),
  );
}

it(
  'selects on the ./react-native entry what Node’s ICU does, in every cell, but where the range defect holds',
  () => {
    // ICU must hold each language's own rules, or agreeing with it proves nothing.
    expect(
      TAGS.filter(
        (tag) =>
          new Intl.Locale(new Intl.PluralRules(tag).resolvedOptions().locale).language !==
          new Intl.Locale(tag).language,
      ),
    ).toEqual([]);
    expect(TAGS.length).toBe(151);
    const cells = Object.values(CELLS);
    const differing = differences(Object.keys(CELLS), cells, realm(cells));
    expect(
      differing.filter(([, key]) => !exempt.has(key!)).map(([name, key]) => `${name}: ${key}`),
    ).toEqual([]);
    const keys = new Set(differing.map(([, key]) => key));
    expect([...exempt].filter((key) => !keys.has(key))).toEqual([]);
  },
  WALK_TIMEOUT_MS,
);

/**
 * An app loads only its own languages' number data, and FormatJS formats any other locale in the first one loaded: a
 * count must never take that language's compact digits. With one language's number data alone, no selection is worse
 * than FormatJS's own, and that language's own selections are ICU's but where the range defect holds; uz-Cyrl's number
 * file serves its counts, whose rules are uz's.
 */
it.each(['bn', 'hi', 'ja', 'de', 'fr', 'uz-Cyrl'])(
  'selects no worse than FormatJS alone with %s’s number data only',
  (only) => {
    const names = ['default', 'compact', 'scientific'];
    const cells = names.map((name) => CELLS[name]!);
    const differing = differences(names, cells, realm(cells, [only]));
    expect(
      differing.filter(([, , , plain, rule]) => plain === rule).map((row) => row.join(' ')),
    ).toEqual([]);
    expect(
      differing
        .filter(([, key]) => key!.split(' ')[0] === only && !exempt.has(key!))
        .map((row) => row.join(' ')),
    ).toEqual([]);
  },
  WALK_TIMEOUT_MS,
);

/** With bn's number data loaded first, an fr count still takes fr's compact digits, not bn's lakh and crore. */
it(
  'selects fr’s compact counts as ICU does with bn’s number data loaded before fr’s',
  () => {
    const differing = differences(
      ['compact'],
      [CELLS['compact']!],
      realm([CELLS['compact']!], ['bn', 'fr']),
    );
    expect(
      differing
        .filter(([, key]) => key!.split(' ')[0] === 'fr' && !exempt.has(key!))
        .map((row) => row.join(' ')),
    ).toEqual([]);
  },
  WALK_TIMEOUT_MS,
);
