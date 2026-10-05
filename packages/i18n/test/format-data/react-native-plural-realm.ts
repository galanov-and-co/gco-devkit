/**
 * Run in a fresh Node process (`react-native-plural-fractions.integration.test.ts`): the `./react-native` entry, then
 * each tag's plural file, the first on the path the entry's lookup takes, and number files, as a mobile app imports
 * them after the entry. argv[2] is `{ tags, samples, cells, numberData? }` as JSON, `cells` a list of options and
 * `numberData` the only number files to load (each tag's when absent). Prints, per cell, `{ entry, plain }`, each `{
 * tag: { cardinal: rules, ordinal: rules } | { threw: message } }`, `plain` by FormatJS's own class.
 */
import '../../src/react-native/index.ts';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tags, samples, cells, numberData } = JSON.parse(process.argv[2] ?? '') as {
  tags: string[];
  samples: number[];
  cells: Intl.PluralRulesOptions[];
  numberData?: string[];
};

/** `tag`, then each cut back one subtag. */
const truncations = (tag: string): string[] => tag.split('-').map((_, i, parts) => parts.slice(0, parts.length - i).join('-'));

for (const data of ['intl-pluralrules', 'intl-numberformat']) {
  for (const tag of data === 'intl-numberformat' && numberData !== undefined ? numberData : tags) {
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
const Plain = Object.getPrototypeOf(Intl.PluralRules) as typeof Intl.PluralRules;
const run = (Class: typeof Intl.PluralRules, options: Intl.PluralRulesOptions): Record<string, unknown> => {
  const cell: Record<string, unknown> = {};
  for (const tag of tags) {
    try {
      const select = (type: Intl.PluralRuleType): string[] => {
        const rules = new Class(tag, { localeMatcher: 'lookup', ...options, type });
        return samples.map((n) => rules.select(n));
      };
      cell[tag] = { cardinal: select('cardinal'), ordinal: select('ordinal') };
    } catch (error) {
      cell[tag] = { threw: (error as Error).message };
    }
  }
  return cell;
};
const printed = cells.map((options) => ({ entry: run(Intl.PluralRules, options), plain: run(Plain, options) }));
process.stdout.write(JSON.stringify(printed));
