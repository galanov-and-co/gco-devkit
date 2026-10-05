/**
 * Run in a fresh Node process (`react-native-plural-fractions.integration.test.ts`): the `./react-native` entry, then
 * each tag's plural and number files, the first on the path the entry's lookup takes, as a mobile app imports them
 * after the entry. argv[2] is `{ tags, samples, cells }` as JSON, `cells` a list of options. Prints, per cell, `{ tag:
 * { cardinal: rules, ordinal: rules } | { threw: message } }`.
 */
import '../../src/react-native/index.ts';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tags, samples, cells } = JSON.parse(process.argv[2] ?? '') as { tags: string[]; samples: number[]; cells: Intl.PluralRulesOptions[] };

/** `tag`, then each cut back one subtag. */
const truncations = (tag: string): string[] => tag.split('-').map((_, i, parts) => parts.slice(0, parts.length - i).join('-'));

for (const data of ['intl-pluralrules', 'intl-numberformat']) {
  for (const tag of tags) {
    const canonical = new Intl.Locale(tag);
    for (const candidate of [...truncations(canonical.minimize().baseName), ...truncations(canonical.baseName)]) {
      try {
        require(`@formatjs/${data}/locale-data/${candidate}.js`);
        break;
      } catch {
        // Not in this FormatJS release; try the next candidate.
      }
    }
  }
}
const printed = cells.map((options) => {
  const cell: Record<string, unknown> = {};
  for (const tag of tags) {
    try {
      const select = (type: Intl.PluralRuleType): string[] => {
        const rules = new Intl.PluralRules(tag, { ...options, type });
        return samples.map((n) => rules.select(n));
      };
      cell[tag] = { cardinal: select('cardinal'), ordinal: select('ordinal') };
    } catch (error) {
      cell[tag] = { threw: (error as Error).message };
    }
  }
  return cell;
});
process.stdout.write(JSON.stringify(printed));
