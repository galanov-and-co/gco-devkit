/**
 * The `./react-native` entry's operand repair (FormatJS 7.1.0 rounds the count in standard notation whatever the
 * instance's, and reads a compact exponent off that rounding), swept: in a fresh realm holding the plural and number
 * files of every registry language with plural rules, each selects, cardinal and ordinal, what Node's ICU selects for
 * every sample under each option cell, but where FormatJS's rule-order defect holds.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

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
 * FormatJS's defect, not ours to fix: from 6.4.0 its generated rules for fr and pt test `one` (an integer part of 0
 * or 1) before `many` (… or an exponent outside 0..5). Both hold for a count under 1 in scientific or engineering
 * notation (0.5 is 5E-1), and FormatJS selects one there, where ICU selects many. Correcting it here would mean
 * evaluating CLDR's rules ourselves. Keyed `tag type`, each sample listed differs from ICU in some cell and every other
 * sample agrees in every cell: when FormatJS selects as ICU does, this goes red, and the entry comes off it
 * (galanov-and-co/gco-devkit#1371).
 */
const SMALL_FRACTIONS = '-0.5 0.000015 0.001 0.0015 0.01 0.1 0.25 0.5 1e-7';
const ORDER_DEFECT: Record<string, string> = {
  'fr c': SMALL_FRACTIONS,
  'pt c': SMALL_FRACTIONS,
};
const exempt = new Set(
  Object.entries(ORDER_DEFECT).flatMap(([key, samples]) =>
    samples.split(' ').map((sample) => `${key} ${sample}`),
  ),
);

/**
 * CLDR 49's new rules, which intl-pluralrules 7 ships and Node's ICU (CLDR 48) has not: es's, af's and bg's ordinals
 * and vi's cardinal one. Keyed `tag type`, every sample of each is exempt, as its rules differ from ICU's, not its
 * operand: when Node's ICU moves to CLDR 49 the pair agrees in every cell, this goes red, and it comes off.
 */
const CLDR_49_RULES = ['es o', 'af o', 'bg o', 'vi c'];
const newRules = (key: string): boolean => CLDR_49_RULES.some((pair) => key.startsWith(`${pair} `));

type Selections = Record<string, Record<Intl.PluralRuleType, string[]>>;
const TAGS = LANGUAGES.map((language) => language.code).filter((tag) => !hasOtherOnlyPlurals(tag));

interface Printed {
  entry: Selections;
  plain?: Selections;
}

/**
 * A fresh realm (`react-native-plural-realm.ts`) that imports its files once, then selects each cell asked of it in
 * turn. A realm that exits fails every cell still waiting and every cell asked of it afterwards.
 */
async function openRealm(numberData?: string[]): Promise<{
  select: (cell: Intl.PluralRulesOptions, plain?: boolean) => Promise<Printed>;
  close: () => void;
}> {
  const input = JSON.stringify({ tags: TAGS, samples: SAMPLES, numberData });
  const child = spawn(TSX, [path.join(here, 'react-native-plural-realm.ts'), input], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting: { resolve: (line: string) => void; reject: (error: Error) => void }[] = [];
  let exited: Error | undefined;
  createInterface({ input: child.stdout }).on('line', (line) => waiting.shift()?.resolve(line));
  // `close`, not `exit`: it follows the last line the realm printed, so no answered cell is failed.
  child.on('close', (code) => {
    exited = new Error(`the realm exited with ${String(code)}`);
    for (const { reject } of waiting.splice(0)) reject(exited);
  });
  // A write to a realm that is gone (EPIPE) is that same failure, which `close` reports.
  child.stdin.on('error', () => undefined);
  const next = (): Promise<string> =>
    new Promise((resolve, reject) => {
      if (exited === undefined) waiting.push({ resolve, reject });
      else reject(exited);
    });
  expect(await next()).toBe('ready');
  return {
    select: async (cell, plain = false) => {
      const line = next();
      child.stdin.write(`${JSON.stringify({ cell, plain })}\n`);
      return JSON.parse(await line) as Printed;
    },
    close: () => child.stdin.end(),
  };
}

/**
 * Every `[cell name, tag type sample, entry, plain, ICU]` where the entry differs from Node's ICU; `plain` is `-` where
 * the realm was not asked for FormatJS's own selections.
 */
function differences(name: string, cell: Intl.PluralRulesOptions, printed: Printed): string[][] {
  return TAGS.flatMap((tag) =>
    (['cardinal', 'ordinal'] as const).flatMap((type) => {
      const icu = new Intl.PluralRules(tag, { ...cell, type });
      return SAMPLES.flatMap((n, index) => {
        const [entry, plain] = [
          printed.entry[tag]?.[type]?.[index],
          printed.plain === undefined ? '-' : printed.plain[tag]?.[type]?.[index],
        ];
        const rule = icu.select(n);
        return entry === rule
          ? []
          : [[name, `${tag} ${type[0]} ${n}`, String(entry), String(plain), rule]];
      });
    }),
  );
}

it('compares against an ICU that holds each registry language’s own rules', () => {
  // ICU must hold each language's own rules, or agreeing with it proves nothing.
  expect(
    TAGS.filter(
      (tag) =>
        new Intl.Locale(new Intl.PluralRules(tag).resolvedOptions().locale).language !==
        new Intl.Locale(tag).language,
    ),
  ).toEqual([]);
  expect(TAGS.length).toBe(145);
});

/** The realm holding every language's number data, shared by the sweep's cells, and each swept cell's differing keys. */
let everyLanguage: Awaited<ReturnType<typeof openRealm>> | undefined;
const swept = new Map<string, Set<string>>();
beforeAll(async () => {
  everyLanguage = await openRealm();
}, WALK_TIMEOUT_MS);
afterAll(() => everyLanguage?.close());

it.each(Object.keys(CELLS))(
  'selects on the ./react-native entry what Node’s ICU does in the %s cell, but where the rule-order defect holds',
  async (name) => {
    const differing = differences(name, CELLS[name]!, await everyLanguage!.select(CELLS[name]!));
    swept.set(name, new Set(differing.map(([, key]) => key!)));
    expect(
      differing.filter(([, key]) => !exempt.has(key!) && !newRules(key!)).map(([, key]) => `${name}: ${key}`),
    ).toEqual([]);
  },
  WALK_TIMEOUT_MS,
);

// Reads what the cell tests above recorded, so it must run with them: alone (`-t`) it fails on the first assertion
// rather than pass on a sweep that never ran.
it('lists in the rule-order defect only samples that still differ from ICU in some cell', () => {
  expect([...swept.keys()]).toEqual(Object.keys(CELLS));
  const keys = new Set([...swept.values()].flatMap((set) => [...set]));
  expect([...exempt].filter((key) => !keys.has(key))).toEqual([]);
  expect(CLDR_49_RULES.filter((pair) => ![...keys].some((key) => key.startsWith(`${pair} `)))).toEqual([]);
});

/**
 * An app loads only its own languages' number data, and FormatJS formats any other locale in the first one loaded: a
 * count must never take that language's compact digits. With one language's number data alone, no selection is worse
 * than FormatJS's own, and that language's own selections are ICU's but where the rule-order defect holds; uz-Cyrl's
 * number file serves its counts, whose rules are uz's.
 */
it.each(['bn', 'hi', 'ja', 'de', 'fr', 'uz-Cyrl'])(
  'selects no worse than FormatJS alone with %s’s number data only',
  async (only) => {
    const realm = await openRealm([only]);
    try {
      for (const name of ['default', 'compact', 'scientific']) {
        const printed = await realm.select(CELLS[name]!, true);
        // Without FormatJS's own selections the next assertion would pass on anything.
        expect(printed.plain).toBeDefined();
        const differing = differences(name, CELLS[name]!, printed);
        expect(
          differing.filter(([, , , plain, rule]) => plain === rule).map((row) => row.join(' ')),
        ).toEqual([]);
        expect(
          differing
            .filter(([, key]) => key!.split(' ')[0] === only && !exempt.has(key!))
            .map((row) => row.join(' ')),
        ).toEqual([]);
      }
    } finally {
      realm.close();
    }
  },
  WALK_TIMEOUT_MS,
);

/** With bn's number data loaded first, an fr count still takes fr's compact digits, not bn's lakh and crore. */
it(
  'selects fr’s compact counts as ICU does with bn’s number data loaded before fr’s',
  async () => {
    const realm = await openRealm(['bn', 'fr']);
    try {
      const differing = differences(
        'compact',
        CELLS['compact']!,
        await realm.select(CELLS['compact']!),
      );
      expect(
        differing
          .filter(([, key]) => key!.split(' ')[0] === 'fr' && !exempt.has(key!))
          .map((row) => row.join(' ')),
      ).toEqual([]);
    } finally {
      realm.close();
    }
  },
  WALK_TIMEOUT_MS,
);
