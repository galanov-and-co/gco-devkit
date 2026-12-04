/**
 * The `./react-native` entry installs the relative-time `other` fallback (decisions.md PD-55) and lookup plural
 * matching: in a fresh Node realm that loads the entry and then Hermes' 7 languages' data (uz-Cyrl with uz's plural
 * data, beside ru's), each prints CLDR 48's relative time of 3 days, and uz-Cyrl and sr-Latn select their own CLDR
 * plural rules. A fresh process, because the entry replaces the realm's `Intl` constructors.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { FRACTION_CASES, MYV_THREE_DAYS, RELATIVE_THREE_DAYS } from './cases.ts';
import type { RangeRules } from './cases.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(here, '../../node_modules/.bin/tsx');

describe('the ./react-native entry in a fresh realm', () => {
  it('prints CLDR 48’s relative time of 3 days for Hermes’ 7, and selects uz-Cyrl’s and sr-Latn’s own plurals', () => {
    // The host's default locale is pinned: a number resolves to it (below), and Node reads it from LC_ALL.
    const env = { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };
    const printed = JSON.parse(execFileSync(TSX, [path.join(here, 'react-native-realm.ts')], { encoding: 'utf8', env })) as unknown;
    const expected = {
      ...Object.fromEntries(
        ['ba', 'tg', 'tt', 'szl', 'tyv', 'uz-Cyrl'].map((code) => [code, RELATIVE_THREE_DAYS[code]]),
      ),
      myv: MYV_THREE_DAYS,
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
      // sparse array's uz-Cyrl by lookup, and a number (no locales) to the host's default locale, whose data is
      // loaded (en's, a fraction case's), as ECMA-402's DefaultLocale and the engines do; FormatJS's own default, the
      // CLDR root rules the entry registers as `und`, only where the host's has no data.
      'resolved array-like, sparse, number': ['uz', 'uz', 'en-US'],
      // The operand repair: each fraction selects what Node's ICU does (asserted below).
      fractions: Object.fromEntries(FRACTION_CASES.map(([label, , , , , rule]) => [label, rule])),
    };
    expect(printed).toEqual(expected);
  }, WALK_TIMEOUT_MS);

  it('expects of each fraction what Node’s ICU selects', () => {
    const icu = FRACTION_CASES.map(([, tag, n, options, end]) => {
      const rules = new Intl.PluralRules(tag, options) as RangeRules;
      return end === undefined ? rules.select(n) : rules.selectRange(n, end);
    });
    expect(icu).toEqual(FRACTION_CASES.map(([, , , , , rule]) => rule));
  });
});
