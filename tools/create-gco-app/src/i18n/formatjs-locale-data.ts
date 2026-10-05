import { readFileSync } from 'node:fs';

export const FORMAT_JS_LOCALE_DATA_PACKAGES = {
  pluralRules: '@formatjs/intl-pluralrules',
  numberFormat: '@formatjs/intl-numberformat',
  dateTimeFormat: '@formatjs/intl-datetimeformat',
  relativeTimeFormat: '@formatjs/intl-relativetimeformat',
  listFormat: '@formatjs/intl-listformat',
} as const;

type PackageName = (typeof FORMAT_JS_LOCALE_DATA_PACKAGES)[keyof typeof FORMAT_JS_LOCALE_DATA_PACKAGES];

interface LocaleDataMetadata {
  schemaVersion: 1;
  packages: Record<PackageName, { version: string; tags: string[] }>;
}

export type FormatJsLocaleData = {
  [K in keyof typeof FORMAT_JS_LOCALE_DATA_PACKAGES]: string[];
};

const metadata = JSON.parse(
  readFileSync(
    new URL('../../dependencies/formatjs/locale-data.json', import.meta.url),
    'utf8',
  ),
) as LocaleDataMetadata;

const availableTags = Object.fromEntries(
  Object.entries(metadata.packages).map(([packageName, entry]) => [
    packageName,
    new Set(entry.tags),
  ]),
) as Record<PackageName, Set<string>>;

const equivalentTags = Object.fromEntries(
  Object.entries(metadata.packages)
    .map(([packageName, entry]) => {
      const index = new Map<string, string[]>();
      for (const tag of entry.tags) {
        const maximized = new Intl.Locale(tag).maximize().baseName;
        index.set(maximized, [...(index.get(maximized) ?? []), tag]);
      }
      for (const equivalents of index.values()) {
        equivalents.sort((left, right) => {
          const specificity = right.split('-').length - left.split('-').length;
          return specificity || left.localeCompare(right);
        });
      }
      return [packageName, index];
    }),
  ) as Record<PackageName, Map<string, string[]>>;

function lookupPrefixes(locale: string): string[] {
  const parts = new Intl.Locale(Intl.getCanonicalLocales(locale)[0]!).baseName.split('-');
  const prefixes: string[] = [];
  while (parts.length > 0) {
    prefixes.push(parts.join('-'));
    parts.pop();
  }
  return prefixes;
}

/**
 * The file the `./react-native` entry's PluralRules lookup reaches: the minimized tag or a truncation of it, then the
 * tag or a truncation of it (`pt-Latn-PT` → `pt-PT`, `uz-Cyrl` → `uz`, `sr-Latn` → `sr`). An equivalent the lookup
 * never reaches is no answer: FormatJS keys `sh`'s data under `sh` and canonicalizes every request for it to `sr-Latn`.
 * i18n-cli's `pluralLookupPath` takes the same path; the two share their test cases.
 */
function resolvePluralRulesTag(packageName: PackageName, locale: string): string | null {
  const canonical = new Intl.Locale(Intl.getCanonicalLocales(locale)[0]!);
  const candidates = [...lookupPrefixes(canonical.minimize().baseName), ...lookupPrefixes(canonical.baseName)];
  return candidates.find((candidate) => availableTags[packageName].has(candidate)) ?? null;
}

function resolveFormatterTag(packageName: PackageName, locale: string): string | null {
  const canonical = new Intl.Locale(Intl.getCanonicalLocales(locale)[0]!).baseName;
  const available = availableTags[packageName];
  if (available.has(canonical)) return canonical;

  const maximized = new Intl.Locale(canonical).maximize().baseName;
  const equivalent = equivalentTags[packageName].get(maximized);
  if (equivalent?.[0]) return equivalent[0];

  return lookupPrefixes(canonical).find((candidate) => available.has(candidate)) ?? null;
}

export function resolveFormatJsLocaleDataTag(
  packageName: PackageName,
  locale: string,
): string {
  const resolved = packageName === '@formatjs/intl-pluralrules'
    ? resolvePluralRulesTag(packageName, locale)
    : resolveFormatterTag(packageName, locale);

  if (resolved === null) {
    throw new Error(
      `Mobile locale "${locale}" has no compatible locale data in ${packageName}. ` +
        'Choose a locale supported by every generated React Native Intl polyfill.',
    );
  }
  return resolved;
}

/** Resolve real, package-specific static locale-data imports for React Native. */
export function resolveFormatJsLocaleData(locales: readonly string[]): FormatJsLocaleData {
  return Object.fromEntries(
    Object.entries(FORMAT_JS_LOCALE_DATA_PACKAGES).map(([key, packageName]) => [
      key,
      [
        ...new Set(
          locales.map((locale) => resolveFormatJsLocaleDataTag(packageName, locale)),
        ),
      ].sort(),
    ]),
  ) as FormatJsLocaleData;
}

export function getFormatJsLocaleDataMetadata(): LocaleDataMetadata {
  return metadata;
}
