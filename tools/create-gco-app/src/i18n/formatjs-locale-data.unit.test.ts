import { describe, expect, it } from 'vitest';
import {
  FORMAT_JS_LOCALE_DATA_PACKAGES,
  getFormatJsLocaleDataMetadata,
  resolveFormatJsLocaleData,
  resolveFormatJsLocaleDataTag,
} from './formatjs-locale-data.js';

describe('FormatJS locale-data resolution', () => {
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

  it('resolves every package filename and its minimized/maximized forms back into that package', () => {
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
