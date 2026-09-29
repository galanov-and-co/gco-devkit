/**
 * Run in a fresh Node process (`react-native.integration.test.ts`): the `./react-native` entry, then Hermes' 10
 * languages' FormatJS data as a mobile app imports it after the entry, then each one's relative time of 3 days, and
 * ceb's message plural for 3. Prints `{ code: string | { threw: message }, 'plural ceb 3': [rule, rule] }` as JSON.
 */
import '../../src/react-native/index.ts';

import { createRequire } from 'node:module';

import { pluralRuleFor } from '../../src/registry/format-locale.ts';

const require = createRequire(import.meta.url);
const HERMES_TEN = ['ceb', 'ba', 'tg', 'tt', 'ab', 'bua', 'myv', 'szl', 'tyv', 'uz-Cyrl'];
/** uz-Cyrl's plural rules resolve to ru's under FormatJS best-fit, so its app also carries ru's plural data. */
const EXTRA_PLURALS = ['ru'];

async function load(pkg: string, tag: string): Promise<void> {
  let file: string;
  try {
    file = require.resolve(`@formatjs/${pkg}/locale-data/${tag}.js`);
  } catch {
    return; // FormatJS has no such file: the language takes the package's fallback, as on Hermes.
  }
  await import(file);
}

for (const tag of [...HERMES_TEN, ...EXTRA_PLURALS]) await load('intl-pluralrules', tag);
for (const tag of HERMES_TEN) {
  await load('intl-numberformat', tag);
  await load('intl-relativetimeformat', tag);
}
const printed: Record<string, unknown> = {};
for (const tag of HERMES_TEN) {
  try {
    printed[tag] = new Intl.RelativeTimeFormat(tag).format(3, 'day');
  } catch (error) {
    printed[tag] = { threw: (error as Error).message };
  }
}
printed['plural ceb 3'] = [new Intl.PluralRules('ceb').select(3), pluralRuleFor('ceb').select(3)];
process.stdout.write(JSON.stringify(printed));
