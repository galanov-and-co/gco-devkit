/**
 * The `./react-native` entry's operand repair (FormatJS 6.3.15 composes 1.5 as `1.0.5` and drops trailing zeros),
 * swept: in a fresh realm holding the plural file of every registry language with plural rules, each selects, cardinal
 * and ordinal, what Node's ICU selects for every fractional sample under each digit option set, but for the languages
 * FormatJS's range defect holds.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { hasOtherOnlyPlurals, LANGUAGES } from '../../src/registry/index.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(here, '../../node_modules/.bin/tsx');

const SAMPLES = [0.5, 1.5, 2.5, 3.5, 5.5, 10.5, 11.5, 21.5, 100.5, 1000.5, 0.1, 0.01, 0.001, 0.25, 1.1, 1.01, 1.25, 2.05, -0.5, -1.5];

/**
 * FormatJS's second defect, not ours to fix: its generated rules test a CLDR integer range (`n % 100 = 11..99`,
 * `n = 0..1`) as an interval, where CLDR's matches integers only, so ar's 11.5 selects many and ak's 0.5 one; ICU
 * selects other. Correcting it here would mean evaluating CLDR's rules ourselves. Each language listed must still
 * differ from ICU: when FormatJS generates integer-only ranges, this list goes red, and the language comes off it.
 */
const RANGE_DEFECT = ['ak', 'ar', 'be', 'bho', 'br', 'ga', 'gd', 'ln', 'lt', 'lv', 'mg', 'mt', 'ne', 'nso', 'pa', 'pa-Arab', 'ti'];

/** Digit options, each a separate sweep: as given, and with trailing zeros kept two ways. */
const OPTIONS: readonly Intl.PluralRulesOptions[] = [{}, { minimumFractionDigits: 2 }, { minimumSignificantDigits: 3, maximumSignificantDigits: 3 }];

describe('fraction plural rules on the ./react-native entry', () => {
  it.each(OPTIONS)('select what Node’s ICU does for every registry language with plural rules, but the range defect’s, under %o', (options) => {
    const tags = LANGUAGES.map((language) => language.code).filter((tag) => !hasOtherOnlyPlurals(tag));
    const printed = JSON.parse(
      execFileSync(TSX, [path.join(here, 'react-native-plural-realm.ts'), JSON.stringify({ tags, samples: SAMPLES, options })], { encoding: 'utf8' }),
    ) as Record<string, Record<Intl.PluralRuleType, string[]>>;
    // ICU must hold each language's own rules, or agreeing with it proves nothing.
    expect(tags.filter((tag) => new Intl.Locale(new Intl.PluralRules(tag).resolvedOptions().locale).language !== new Intl.Locale(tag).language)).toEqual([]);
    const differing = tags.filter((tag) =>
      (['cardinal', 'ordinal'] as const).some((type) => {
        const icu = new Intl.PluralRules(tag, { ...options, type });
        return SAMPLES.some((n, index) => printed[tag]?.[type]?.[index] !== icu.select(n));
      }),
    );
    expect(tags.length).toBe(151);
    expect(differing.sort()).toEqual(RANGE_DEFECT);
  }, WALK_TIMEOUT_MS);
});
