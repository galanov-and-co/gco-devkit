import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import { hasOtherOnlyPlurals, LANGUAGES, PSEUDO_LOCALES, resolveFormatLocale } from '@galanov-and-co/i18n/registry';

import { pluralData, pluralDataFiles, pluralLookupPath } from '../src/sync/mobile.js';

const require = createRequire(import.meta.url);

/**
 * Each tag's plural file: the first the `./react-native` entry's lookup reaches. create-gco-app's
 * `formatjs-locale-data.unit.test.ts` carries these cases verbatim, so the two generators pick the same file, and fails
 * when the copies differ.
 */
const PLURAL_LOOKUP_CASES = [
  ['uz-Cyrl', 'uz'],
  ['sr-Latn', 'sr'],
  ['sr-Latn-BA', 'sr'],
  ['sh', 'sr'],
  ['sh-RS', 'sr'],
  ['mo', 'ro'],
  ['ro-RO', 'ro'],
  ['ro-Latn-RO', 'ro'],
  ['tl', 'fil'],
  ['tl-PH', 'fil'],
  ['pt-Latn-PT', 'pt-PT'],
  ['pt-BR', 'pt'],
  ['zh-TW', 'zh'],
  ['kmr', 'ku'],
  ['iw', 'he'],
  ['ar-XB', 'ar'],
  ['en-XA', 'en'],
] as const;

const file = (tag: string): string => `@formatjs/intl-pluralrules/locale-data/${tag}.js`;

describe('the mobile plural locale-data file', () => {
  it.each(PLURAL_LOOKUP_CASES)('is the one the runtime lookup reaches for %s: %s', (tag, expected) => {
    expect(pluralData(tag)).toBe(file(expected));
  });

  it('is, for every registry and pseudo tag with plural rules, the first file on its lookup path', () => {
    const tags = [...LANGUAGES.map((l) => l.code), ...PSEUDO_LOCALES.map((p) => p.code)].filter((tag) => !hasOtherOnlyPlurals(tag));
    const exists = (tag: string): boolean => {
      try {
        require.resolve(file(tag));
        return true;
      } catch {
        return false;
      }
    };
    const wrong = tags.filter((tag) => pluralData(tag) !== file(pluralLookupPath(tag).find(exists) ?? 'none'));
    // A floor, so a filter that empties the walk fails: 147 of the registry's 191 languages and 2 pseudo-locales have
    // plural rules, and the floor keeps the slack of 3 it had at 153 of 216.
    expect(tags.length).toBeGreaterThan(144);
    expect(wrong).toEqual([]);
  });

  it.each([
    ['kbd', ['ru']],
    ['bi', ['en']],
    ['uz-Cyrl', ['uz']],
    ['ba', []],
    ['en', ['en']],
  ] as const)('lists for %s its own file and the one its numbers and relative times format as: %j', (tag, expected) => {
    expect(pluralDataFiles(tag)).toEqual(expected.map(file));
  });

  it('lists, for every registry language, the file of each locale its numbers and relative times format as', () => {
    const proxied = LANGUAGES.map((l) => l.code).flatMap((tag) =>
      (['number', 'relativeTime'] as const).map((set) => [tag, resolveFormatLocale(tag, set)] as const).filter(([, locale]) => locale !== tag),
    );
    // A floor, so a registry without proxies fails the walk: 25 languages format the two sets as another's.
    expect(new Set(proxied.map(([tag]) => tag)).size).toBeGreaterThan(20);
    expect(proxied.filter(([tag, locale]) => !pluralDataFiles(tag).includes(pluralData(locale) ?? 'none'))).toEqual([]);
  });

  it('passes the startup check in a fresh ./react-native realm holding that file alone, for each case', () => {
    // One realm per tag, as an app ships it: FormatJS registers sh.js, mo.js and tl.js under their own tags, yet
    // canonicalizes every request for them, so lookup never reaches them.
    const script = [
      "import '@galanov-and-co/i18n/react-native';",
      "import { createRequire } from 'node:module';",
      'const [, entry, tag, id] = process.argv;',
      'createRequire(entry)(id);',
      "process.stdout.write(String(Intl.PluralRules.supportedLocalesOf([tag], { localeMatcher: 'lookup' }).length > 0));",
    ].join('\n');
    const entry = require.resolve('@galanov-and-co/i18n/react-native');
    const refused = PLURAL_LOOKUP_CASES.map(([tag]) => tag).filter(
      (tag) => execFileSync(process.execPath, ['--input-type=module', '-e', script, entry, tag, pluralData(tag) ?? ''], { encoding: 'utf8' }) !== 'true',
    );
    expect(refused).toEqual([]);
  });
});
