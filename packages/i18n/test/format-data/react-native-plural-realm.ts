/**
 * Run in a fresh Node process (`react-native-plural-fractions.integration.test.ts`): the `./react-native` entry, then
 * each tag's plural file, the first on the path the entry's lookup takes, as a mobile app imports it after the entry.
 * en's number data loads too: the entry formats each count by it before selecting. argv[2] is `{ tags, samples,
 * options }` as JSON. Prints `{ tag: { cardinal: rules, ordinal: rules } | { threw: message } }`.
 */
import '../../src/react-native/index.ts';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tags, samples, options } = JSON.parse(process.argv[2] ?? '') as { tags: string[]; samples: number[]; options: Intl.PluralRulesOptions };
require('@formatjs/intl-numberformat/locale-data/en.js');

/** `tag`, then each cut back one subtag. */
const truncations = (tag: string): string[] => tag.split('-').map((_, i, parts) => parts.slice(0, parts.length - i).join('-'));

for (const tag of tags) {
  const canonical = new Intl.Locale(tag);
  for (const candidate of [...truncations(canonical.minimize().baseName), ...truncations(canonical.baseName)]) {
    try {
      require(`@formatjs/intl-pluralrules/locale-data/${candidate}.js`);
      break;
    } catch {
      // Not in this FormatJS release; try the next candidate.
    }
  }
}
const printed: Record<string, unknown> = {};
for (const tag of tags) {
  try {
    const select = (type: Intl.PluralRuleType): string[] => samples.map((n) => new Intl.PluralRules(tag, { ...options, type }).select(n));
    printed[tag] = { cardinal: select('cardinal'), ordinal: select('ordinal') };
  } catch (error) {
    printed[tag] = { threw: (error as Error).message };
  }
}
process.stdout.write(JSON.stringify(printed));
