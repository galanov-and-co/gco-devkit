/**
 * The `./react-native` entry installs the relative-time `other` fallback (decisions.md PD-55) and lookup plural
 * matching: in a fresh Node realm that loads the entry and then Hermes' 10 languages' data (uz-Cyrl with uz's plural
 * data, beside ru's), each prints CLDR 48's relative time of 3 days, and uz-Cyrl and sr-Latn select their own CLDR
 * plural rules. A fresh process, because the entry replaces the realm's `Intl` constructors.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { FRACTION_CASES, RELATIVE_THREE_DAYS, TRAILING_ZERO_CASE } from './cases.ts';
import type { RangeRules } from './cases.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(here, '../../node_modules/.bin/tsx');

describe('the ./react-native entry in a fresh realm', () => {
  it('prints CLDR 48’s relative time of 3 days for Hermes’ 10, and selects ceb’s, uz-Cyrl’s and sr-Latn’s own plurals', () => {
    const printed = JSON.parse(execFileSync(TSX, [path.join(here, 'react-native-realm.ts')], { encoding: 'utf8' })) as unknown;
    const expected = {
      ...Object.fromEntries(
        ['ceb', 'ba', 'tg', 'tt', 'ab', 'bua', 'myv', 'szl', 'tyv', 'uz-Cyrl'].map((code) => [code, RELATIVE_THREE_DAYS[code]]),
      ),
      // ceb's message plurals after its data loads: PluralRules and pluralRuleFor both select one for 3.
      'plural ceb 3': ['one', 'one'],
      // CLDR's uz rule (one: n = 1) with ru's data loaded too; ru's would give one, few, one, other. 0.5 is no fraction
      // coverage: unrepaired, FormatJS composes it as `0.0.5`, which reads as 0 and selects other by luck.
      'plural uz-Cyrl 1,3,21,0.5': [
        ['one', 'other', 'other', 'other'],
        ['one', 'other', 'other', 'other'],
      ],
      // CLDR's sr rule (one: i % 10 = 1 and i % 100 != 11; few: i % 10 = 2..4) with sh's data loaded too.
      'plural sr-Latn 1,3,5,21': [
        ['one', 'few', 'other', 'one'],
        ['one', 'few', 'other', 'one'],
      ],
      // Shapes the lookup subclass passes through untouched, resolved as FormatJS resolves them: an array-like's and a
      // sparse array's uz-Cyrl by lookup, and a number (no locales) to the default, the first data loaded.
      'resolved array-like, sparse, number': ['uz', 'uz', 'ceb'],
      // The operand repair: each fraction selects what Node's ICU does (asserted below).
      fractions: Object.fromEntries(FRACTION_CASES.map(([label, , , , , rule]) => [label, rule])),
      'trailing zero': TRAILING_ZERO_CASE.formatjs,
    };
    expect(printed).toEqual(expected);
  }, WALK_TIMEOUT_MS);

  it('expects of each fraction what Node’s ICU selects, and of the trailing zero what it does not', () => {
    const icu = FRACTION_CASES.map(([, tag, n, options, end]) => {
      const rules = new Intl.PluralRules(tag, options) as RangeRules;
      return end === undefined ? rules.select(n) : rules.selectRange(n, end);
    });
    expect(icu).toEqual(FRACTION_CASES.map(([, , , , , rule]) => rule));
    const { tag, n, options, icu: trailing } = TRAILING_ZERO_CASE;
    expect(new Intl.PluralRules(tag, options).select(n)).toBe(trailing);
  });
});
