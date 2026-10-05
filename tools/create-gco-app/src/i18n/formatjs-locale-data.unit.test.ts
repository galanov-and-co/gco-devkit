import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import {
  FORMAT_JS_LOCALE_DATA_PACKAGES,
  getFormatJsLocaleDataMetadata,
  resolveFormatJsLocaleData,
  resolveFormatJsLocaleDataTag,
} from './formatjs-locale-data.js';

/** `tag`, then each cut back one subtag: `pt-Latn-PT`, `pt-Latn`, `pt`. */
function truncations(tag: string): string[] {
  const parts = tag.split('-');
  return parts.map((_, index) => parts.slice(0, parts.length - index).join('-'));
}

/**
 * Each tag's plural file: the first the `./react-native` entry's lookup reaches. i18n-cli's `test/plural-data.test.ts`
 * carries these cases verbatim, so the two generators pick the same file; a test below fails when the copies differ.
 * Neither package can import the other's tests, and the table is test data, not something `@galanov-and-co/i18n` ships.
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

/** A test file's `PLURAL_LOOKUP_CASES` pairs, read from its source. */
function pluralLookupCases(source: string): string[][] {
  const table = /const PLURAL_LOOKUP_CASES = \[([\s\S]*?)\] as const;/.exec(source)?.[1] ?? '';
  return [...table.matchAll(/\['([^']+)', '([^']+)'\]/g)].map(([, tag, file]) => [tag!, file!]);
}

describe('FormatJS locale-data resolution', () => {
  it('carries the same plural lookup cases as i18n-cli', () => {
    const own = pluralLookupCases(readFileSync(new URL(import.meta.url), 'utf8'));
    const cli = pluralLookupCases(readFileSync(new URL('../../../i18n-cli/test/plural-data.test.ts', import.meta.url), 'utf8'));
    expect(own).toEqual(PLURAL_LOOKUP_CASES.map((pair) => [...pair]));
    expect(cli).toEqual(own);
  });

  it.each(PLURAL_LOOKUP_CASES)('resolves %s’s plural rules to the file the runtime lookup reaches: %s', (tag, expected) => {
    expect(resolveFormatJsLocaleDataTag(FORMAT_JS_LOCALE_DATA_PACKAGES.pluralRules, tag)).toBe(expected);
  });

  it.each([
    ['pt-BR', 'pt', 'pt'],
    ['pt-PT', 'pt-PT', 'pt-PT'],
    ['pt-Latn-PT', 'pt-PT', 'pt-PT'],
    ['zh-Hant', 'zh', 'zh-Hant'],
    ['zh-Hant-HK', 'zh', 'zh-Hant-HK'],
    ['sr-Latn-BA', 'sr', 'sr-Latn-BA'],
    ['ff-Latn-BF', 'ff', 'ff-Latn-BF'],
    ['sr-Cyrl-BA', 'sr', 'sr-Cyrl-BA'],
    ['ku-Latn-IQ', 'ku', 'ku-Latn-IQ'],
    ['zh-Hans-HK', 'zh', 'zh-Hans-HK'],
    ['zh-TW', 'zh', 'zh-Hant'],
    ['kok-Latn', 'kok-Latn', 'kok-Latn'],
    // The ./react-native entry's PluralRules lookup reaches uz's and sr's files, never ru's or sh's.
    ['uz-Cyrl', 'uz', 'uz-Cyrl'],
    ['sr-Latn', 'sr', 'sr-Latn'],
  ])('maps %s without inventing a package filename', (locale, plural, formatter) => {
    const resolved = resolveFormatJsLocaleData([locale]);
    expect(resolved.pluralRules).toEqual([plural]);
    for (const key of ['numberFormat', 'dateTimeFormat', 'relativeTimeFormat', 'listFormat'] as const) {
      expect(resolved[key]).toEqual([formatter]);
    }
  });

  it('canonicalizes aliases and deduplicates their imports', () => {
    const resolved = resolveFormatJsLocaleData(['iw', 'he', 'deu', 'de']);
    expect(resolved.pluralRules).toEqual(['de', 'he']);
    expect(resolved.numberFormat).toEqual(['de', 'he']);
  });

  it.each(['co', 'aa', 'qqq'])('rejects unsupported mobile locale %s clearly', (locale) => {
    expect(() => resolveFormatJsLocaleData([locale])).toThrow(
      new RegExp(`${locale}.*@formatjs/intl-pluralrules`),
    );
  });

  it('resolves every package filename and its minimized/maximized forms back into that package, plural rules by lookup', () => {
    const metadata = getFormatJsLocaleDataMetadata();
    for (const packageName of Object.values(FORMAT_JS_LOCALE_DATA_PACKAGES)) {
      const available = new Set(metadata.packages[packageName].tags);
      const availableMaximized = new Set(
        [...available].map((tag) => new Intl.Locale(tag).maximize().baseName),
      );
      for (const tag of available) {
        const locale = new Intl.Locale(tag);
        for (const candidate of [tag, locale.minimize().baseName, locale.maximize().baseName]) {
          const resolved = resolveFormatJsLocaleDataTag(packageName, candidate);
          expect(available.has(resolved), `${packageName}: ${candidate} -> ${resolved}`).toBe(true);
          if (packageName === FORMAT_JS_LOCALE_DATA_PACKAGES.pluralRules) {
            // The file the runtime's lookup reaches: the first available on the minimized tag's truncation path,
            // then the tag's. `sh` maximizes like sr-Latn, yet FormatJS never answers a request from it, so
            // equivalence is no answer here; nor is a file further along the path than one available before it.
            const canonical = new Intl.Locale(Intl.getCanonicalLocales(candidate)[0]!);
            const path = [...truncations(canonical.minimize().baseName), ...truncations(canonical.baseName)];
            const at = path.indexOf(resolved);
            expect(at, `${packageName}: ${candidate} -> ${resolved}, off ${path.join(' ')}`).toBeGreaterThanOrEqual(0);
            expect(path.slice(0, at).filter((earlier) => available.has(earlier)), `${packageName}: ${candidate} -> ${resolved}`).toEqual([]);
            continue;
          }
          const hasEquivalent = availableMaximized.has(
            new Intl.Locale(candidate).maximize().baseName,
          );
          if (hasEquivalent) {
            expect(new Intl.Locale(resolved).maximize().baseName).toBe(
              new Intl.Locale(candidate).maximize().baseName,
            );
          }
        }
      }
    }
  });

  it('keeps metadata versions identical to the exact generated catalog pins', async () => {
    const { getDependencySources } = await import('../dependencies/sources.js');
    const sources = await getDependencySources();
    const metadata = getFormatJsLocaleDataMetadata();
    for (const packageName of Object.values(FORMAT_JS_LOCALE_DATA_PACKAGES)) {
      expect(sources.catalogVersion(packageName)).toBe(metadata.packages[packageName].version);
    }
  });
});
