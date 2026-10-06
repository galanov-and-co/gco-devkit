import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import { resolveFormatLocale } from '../registry/format-locale.js';
import type { DataSet } from '../registry/sets.js';
import { mobileLocaleData, mobilePluralData, pluralLookupPath } from './mobile-data.js';

const require = createRequire(import.meta.url);
const plural = (tag: string): string => `@formatjs/intl-pluralrules/locale-data/${tag}.js`;
const data = (pkg: string, tag: string): string => `@formatjs/intl-${pkg}/locale-data/${tag}.js`;

describe('the locale-data files a React Native app registers for a language', () => {
  it('are, for kbd, ru’s plural rules, then each formatter’s file for the locale kbd formats the set as', () => {
    expect(mobileLocaleData('kbd', require.resolve)).toEqual([
      plural('ru'),
      data('numberformat', 'ru'),
      data('datetimeformat', 'ru'),
      data('relativetimeformat', 'ru'),
      data('listformat', 'ru'),
    ]);
  });

  it('are the language’s own five for a language CLDR has every set of', () => {
    expect(mobileLocaleData('de', require.resolve)).toEqual([
      plural('de'),
      data('numberformat', 'de'),
      data('datetimeformat', 'de'),
      data('relativetimeformat', 'de'),
      data('listformat', 'de'),
    ]);
  });

  it('look plural rules up minimized first, then as given', () => {
    expect(pluralLookupPath('pt-Latn-PT')).toEqual(['pt-PT', 'pt', 'pt-Latn-PT', 'pt-Latn']);
  });
});

describe('the plural files among them', () => {
  // No registry language formats its numbers as one locale and its relative times as another, so a table of the test's
  // own holds each limb: kbd, which has no plural rules of its own, formatting each set as the table says.
  const formatsAs =
    (table: Partial<Record<DataSet, string>>) =>
    (tag: string, set: DataSet): string =>
      tag === 'kbd' ? (table[set] ?? tag) : resolveFormatLocale(tag, set);

  it('hold the rules of the locale the numbers format as and of the locale the relative times format as', () => {
    expect(mobilePluralData('kbd', require.resolve, formatsAs({ number: 'tr', relativeTime: 'pl' }))).toEqual([plural('tr'), plural('pl')]);
  });

  it('hold the number locale’s where relative times are the language’s own, and the reverse', () => {
    expect(mobilePluralData('kbd', require.resolve, formatsAs({ number: 'tr' }))).toEqual([plural('tr')]);
    expect(mobilePluralData('kbd', require.resolve, formatsAs({ relativeTime: 'pl' }))).toEqual([plural('pl')]);
  });

  it('hold the language’s own first, once, where it has rules', () => {
    expect(mobilePluralData('uz-Cyrl', require.resolve)).toEqual([plural('uz')]);
    expect(mobilePluralData('de', require.resolve, () => 'ru')).toEqual([plural('de'), plural('ru')]);
    expect(mobilePluralData('ba', require.resolve)).toEqual([]);
  });
});
