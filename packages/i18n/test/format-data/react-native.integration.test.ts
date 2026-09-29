/**
 * The `./react-native` entry installs the relative-time `other` fallback (decisions.md PD-55): in a fresh Node realm
 * that loads the entry and then Hermes' 10 languages' data (uz-Cyrl with ru's plural data), each prints CLDR 48's
 * relative time of 3 days. A fresh process, because the entry replaces the realm's `Intl` constructors.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { RELATIVE_THREE_DAYS } from './cases.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(here, '../../node_modules/.bin/tsx');

describe('the ./react-native entry in a fresh realm', () => {
  it('prints CLDR 48’s relative time of 3 days for Hermes’ 10, and keeps ceb’s message plural for 3', () => {
    const printed = JSON.parse(execFileSync(TSX, [path.join(here, 'react-native-realm.ts')], { encoding: 'utf8' })) as unknown;
    const expected = {
      ...Object.fromEntries(
        ['ceb', 'ba', 'tg', 'tt', 'ab', 'bua', 'myv', 'szl', 'tyv', 'uz-Cyrl'].map((code) => [code, RELATIVE_THREE_DAYS[code]]),
      ),
      // ceb's message plurals after its data loads: PluralRules and pluralRuleFor both select one for 3.
      'plural ceb 3': ['one', 'one'],
    };
    expect(printed).toEqual(expected);
  }, WALK_TIMEOUT_MS);
});
