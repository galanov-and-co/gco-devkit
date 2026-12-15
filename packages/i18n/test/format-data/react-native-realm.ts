/**
 * Run in a fresh Node process (`react-native.integration.test.ts`): the `./react-native` entry, then the FormatJS
 * data of the 7 registry languages whose relative time throws on Hermes without the entry's fallback, as a mobile app
 * imports it after the entry, then each one's relative time of 3 days, and message plurals through `Intl.PluralRules` and `pluralRuleFor`. Prints `{ code:
 * string | { threw: message }, 'plural <tag> <counts>': [rules, rules], fractions: { label: rule }, ... }` as JSON.
 */
import '../../src/react-native/index.ts';

import { createRequire } from 'node:module';

import { pluralRuleFor, resolveFormatLocale } from '../../src/registry/format-locale.ts';
import { FRACTION_CASES } from './cases.ts';
import type { RangeRules } from './cases.ts';

const require = createRequire(import.meta.url);
const HERMES = ['ba', 'tg', 'tt', 'myv', 'szl', 'tyv', 'uz-Cyrl'];
/**
 * Plural data files beside the seven's own. FormatJS has no uz-Cyrl file, so an app imports uz's for it. ru is a
 * language an Uzbek app ships beside uz-Cyrl: CLDR's one-way uz → ru match made best fit pick ru's rules for uz-Cyrl.
 * sr is sr-Latn's file; sh, which create-gco-app imported for sr-Latn, made best fit throw for sr-Latn. ru is loaded
 * first: an answer of uz is then the lookup's, never the first data's.
 */
const EXTRA_PLURALS = ['ru', 'uz', 'sh', 'sr', ...new Set(FRACTION_CASES.map(([, tag]) => tag))];

async function load(pkg: string, tag: string): Promise<void> {
  let file: string;
  try {
    file = require.resolve(`@formatjs/${pkg}/locale-data/${tag}.js`);
  } catch {
    return; // FormatJS has no such file: the language takes the package's fallback, as on Hermes.
  }
  await import(file);
}

for (const tag of [...HERMES, ...EXTRA_PLURALS]) await load('intl-pluralrules', tag);
// Number data for the fraction cases' languages too: the repair formats a count in its own language.
for (const tag of [...HERMES, ...new Set(FRACTION_CASES.map(([, tag]) => tag))]) await load('intl-numberformat', tag);
// Each language's relative time as the app loads and formats it: as its format_locale (myv as ru).
for (const tag of HERMES) await load('intl-relativetimeformat', resolveFormatLocale(tag, 'relativeTime'));
const printed: Record<string, unknown> = {};
for (const tag of HERMES) {
  try {
    printed[tag] = new Intl.RelativeTimeFormat(resolveFormatLocale(tag, 'relativeTime')).format(3, 'day');
  } catch (error) {
    printed[tag] = { threw: (error as Error).message };
  }
}
function plurals(tag: string, counts: readonly number[]): unknown {
  try {
    return [counts.map((n) => new Intl.PluralRules(tag).select(n)), counts.map((n) => pluralRuleFor(tag).select(n))];
  } catch (error) {
    return { threw: (error as Error).message };
  }
}
printed['plural uz-Cyrl 1,3,21,0.5'] = plurals('uz-Cyrl', [1, 3, 21, 0.5]);
printed['plural sr-Latn 1,3,5,21'] = plurals('sr-Latn', [1, 3, 5, 21]);
/** The locale a PluralRules built from `locales` resolves to, for the shapes FormatJS accepts beside strings and arrays. */
function resolvedLocale(locales: unknown): unknown {
  try {
    return new Intl.PluralRules(locales as string).resolvedOptions().locale;
  } catch (error) {
    return { threw: (error as Error).message };
  }
}
printed['resolved array-like, sparse, number'] = [{ length: 1, 0: 'uz-Cyrl' }, [, 'uz-Cyrl'], 5].map(resolvedLocale);
printed['fractions'] = Object.fromEntries(
  FRACTION_CASES.map(([label, tag, n, options, end]) => {
    const rules = new Intl.PluralRules(tag, options) as RangeRules;
    return [label, end === undefined ? rules.select(n) : rules.selectRange(n, end)];
  }),
);
process.stdout.write(JSON.stringify(printed));
