/**
 * Which FormatJS `locale-data` files a React Native app registers for a language: the choice `gco-i18n sync` writes
 * into the app's `intl-data.ts`, and the one this package's tests load a language with. `resolve` answers for the
 * FormatJS install the files are looked up in, and throws where it has no such file.
 */
import { resolveFormatLocale } from '../registry/format-locale.js';
import type { DataSet } from '../registry/sets.js';
import { localeChain } from '../shared/format-data.js';
import { carriedDataId } from './carried-data.js';

/** Resolves a module id to a file, throwing when there is none: an install's `require.resolve`. */
export type ResolveModule = (id: string) => string;
/** The locale a language formats a set as: the registry's `resolveFormatLocale`, or a test's own table. */
export type FormatLocale = (tag: string, set: DataSet) => string;

export const MOBILE_PLURAL_PACKAGE = '@formatjs/intl-pluralrules';
export const MOBILE_DATE_PACKAGE = '@formatjs/intl-datetimeformat';

/** The FormatJS packages the `./react-native` entry installs, and the data set each resolves its locale by. */
export const MOBILE_DATA_PACKAGES = [
  [MOBILE_PLURAL_PACKAGE, 'number'],
  ['@formatjs/intl-numberformat', 'number'],
  [MOBILE_DATE_PACKAGE, 'date'],
  ['@formatjs/intl-relativetimeformat', 'relativeTime'],
  ['@formatjs/intl-listformat', 'list'],
] as const;

/** `tag`, then each cut back one subtag: `pt-Latn-PT`, `pt-Latn`, `pt`. */
function truncations(tag: string): string[] {
  const out: string[] = [];
  for (let cut = tag; cut !== ''; cut = cut.slice(0, Math.max(cut.lastIndexOf('-'), 0))) out.push(cut);
  return out;
}

/**
 * The tags the `./react-native` entry's `Intl.PluralRules` looks `tag` up by: the canonical tag minimized, then as
 * given, each cut back one subtag at a time (`pt-Latn-PT`: `pt-PT`, `pt`, `pt-Latn-PT`, `pt-Latn`, `pt`; `sh`:
 * `sr-Latn`, `sr`). FormatJS answers from no alias's file (`sh.js`, `mo.js`, `tl.js`): it canonicalizes every request.
 * create-gco-app's `resolvePluralRulesTag` takes the same path; the two share their test cases.
 */
export function pluralLookupPath(tag: string): string[] {
  const canonical = new Intl.Locale(Intl.getCanonicalLocales(tag)[0]!);
  return [...new Set([...truncations(canonical.minimize().baseName), ...truncations(canonical.baseName)])];
}

/**
 * The `locale-data` file `pkg` loads for `tag` (`set` is the data set the package resolves its locale by): the first
 * that exists along the path the runtime looks it up by. For plural rules that is {@link pluralLookupPath}. For the
 * formatters it is its format locale's `localeChain`, the lookup web and Worker data take (`kmr` reads `ku.js`, its
 * canonical alias's; gco-devkit#652). A pseudo tag goes by its own tag too, as the runtime formats it: FormatJS looks
 * `ar-XB` up as `ar`, never as its English source. Where the install has no file on that path, the first carried
 * file along it, by its `@galanov-and-co/i18n/formatjs-data/` id (`carried-data.ts`, decision 78).
 */
export function mobileDataFile(
  { pkg, set, tag }: { readonly pkg: string; readonly set: DataSet; readonly tag: string },
  resolve: ResolveModule,
  formatLocale: FormatLocale = resolveFormatLocale,
): string | undefined {
  const candidates = [...(pkg === MOBILE_PLURAL_PACKAGE ? pluralLookupPath(tag) : new Set([...localeChain(formatLocale(tag, set)), ...localeChain(tag)]))];
  const ids = [...candidates.map((candidate) => `${pkg}/locale-data/${candidate}.js`), ...candidates.map((candidate) => carriedDataId(pkg, candidate))];
  for (const id of ids) {
    try {
      resolve(id);
      return id;
    } catch {
      // Not in this FormatJS release, nor carried; try the next candidate.
    }
  }
  return undefined;
}

/**
 * The plural `locale-data` files an app registers for `tag`: its own, and that of the locale its numbers and of the
 * locale its relative times format as where that is another language (`kbd` formats both as `ru`). FormatJS's
 * `NumberFormat` and `RelativeTimeFormat` select a plural form through an `Intl.PluralRules` of the locale they
 * resolved, so `kbd` without `ru`'s rules prints `через 1 дня`.
 */
export function mobilePluralData(tag: string, resolve: ResolveModule, formatLocale: FormatLocale = resolveFormatLocale): string[] {
  const locales = [tag, formatLocale(tag, 'number'), formatLocale(tag, 'relativeTime')];
  return [...new Set(locales.flatMap((each) => mobileDataFile({ pkg: MOBILE_PLURAL_PACKAGE, set: 'number', tag: each }, resolve) ?? []))];
}

/** Every `locale-data` file an app registers for `tag`, in the order it registers them; none of a package without one. */
export function mobileLocaleData(tag: string, resolve: ResolveModule, formatLocale: FormatLocale = resolveFormatLocale): string[] {
  return MOBILE_DATA_PACKAGES.flatMap(([pkg, set]) =>
    pkg === MOBILE_PLURAL_PACKAGE ? mobilePluralData(tag, resolve, formatLocale) : (mobileDataFile({ pkg, set, tag }, resolve, formatLocale) ?? []),
  );
}
