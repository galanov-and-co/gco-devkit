/**
 * A mobile (Expo) component's surfaces: its locales, the lazy `switch` of catalog `require`s, the `Intl` data loader
 * for the active language, the OS strings (`native.ios.*` and `native.android.*` keys) and the Expo locale config.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

import { localeChain } from '@galanov-and-co/i18n/build';
import { hasOtherOnlyPlurals, resolveFormatLocale } from '@galanov-and-co/i18n/registry';
import type { ComponentSets } from '@galanov-and-co/i18n/registry';

import { HEADER, isPseudo, localesModule } from './output.js';
import type { Output } from './output.js';

const require = createRequire(import.meta.url);

/** Resolves a module id to a file, throwing when there is none: the tool's own install's `require.resolve` by default. */
export type Resolve = (id: string) => string;

export const DATE_PACKAGE = '@formatjs/intl-datetimeformat';

export const PLURAL_PACKAGE = '@formatjs/intl-pluralrules';

/** The FormatJS packages the `./react-native` entry installs, and the data set each resolves its locale by. */
const PACKAGES = [
  [PLURAL_PACKAGE, 'number'],
  ['@formatjs/intl-numberformat', 'number'],
  [DATE_PACKAGE, 'date'],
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
  const canonical = new Intl.Locale(Intl.getCanonicalLocales(tag)[0] as string);
  return [...new Set([...truncations(canonical.minimize().baseName), ...truncations(canonical.baseName)])];
}

/**
 * The `locale-data` file `pkg` loads for `tag`: the first that exists along the path the runtime looks it up by. For
 * plural rules that is {@link pluralLookupPath}. For the formatters it is its format locale's `localeChain`, the lookup
 * web and Worker data take (`kmr` reads `ku.js`, its canonical alias's; gco-devkit#652). A pseudo tag goes by its own
 * tag too, as the runtime formats it: FormatJS looks `ar-XB` up as `ar`, never as its English source.
 */
function dataFile(pkg: string, set: (typeof PACKAGES)[number][1], tag: string, resolve: Resolve = require.resolve): string | undefined {
  const candidates = pkg === PLURAL_PACKAGE ? pluralLookupPath(tag) : new Set([...localeChain(resolveFormatLocale(tag, set)), ...localeChain(tag)]);
  for (const candidate of candidates) {
    const id = `${pkg}/locale-data/${candidate}.js`;
    try {
      resolve(id);
      return id;
    } catch {
      // Not in this FormatJS release; try the next candidate.
    }
  }
  return undefined;
}

/**
 * The plural `locale-data` files `intl-data.ts` requires for `tag`: its own, and that of the locale its numbers and its
 * relative times format as where that is another language (`kbd` formats both as `ru`). FormatJS's `NumberFormat` and
 * `RelativeTimeFormat` select a plural form through an `Intl.PluralRules` of the locale they resolved, so a `kbd` app
 * started cold without `ru`'s rules prints `через 1 дня`.
 */
export const pluralDataFiles = (tag: string): string[] => [
  ...new Set(
    [tag, resolveFormatLocale(tag, 'number'), resolveFormatLocale(tag, 'relativeTime')].flatMap(
      (each) => dataFile(PLURAL_PACKAGE, 'number', each) ?? [],
    ),
  ),
];

const localeData = (tag: string): string[] =>
  PACKAGES.flatMap(([pkg, set]) => (pkg === PLURAL_PACKAGE ? pluralDataFiles(tag) : (dataFile(pkg, set, tag) ?? [])));

/** The date `locale-data` file `intl-data.ts` requires for `tag`, e.g. `@formatjs/intl-datetimeformat/locale-data/ps.js`. */
export const dateData = (tag: string): string | undefined => dataFile(DATE_PACKAGE, 'date', tag);

/** The plural `locale-data` file `intl-data.ts` requires for `tag`, e.g. `@formatjs/intl-pluralrules/locale-data/uz.js` for `uz-Cyrl`. */
export const pluralData = (tag: string): string | undefined => dataFile(PLURAL_PACKAGE, 'number', tag);

/**
 * The FormatJS packages `resolve` finds no `locale-data` file for along `tag`'s chain, which `intl-data.ts` would then
 * leave out. `@formatjs/intl-pluralrules` is exempt for a `plurals: other` language: CLDR has no rules for it, and the
 * package has no file.
 */
export const missingData = (tag: string, resolve: Resolve = require.resolve): string[] =>
  PACKAGES.filter(([pkg, set]) => dataFile(pkg, set, tag, resolve) === undefined)
    .map(([pkg]) => pkg)
    .filter((pkg) => !(pkg === PLURAL_PACKAGE && hasOtherOnlyPlurals(tag)));

export const NATIVE = /^native\.(ios|android)\.(.+)$/;

export function mobileOutputs(
  dir: string,
  sets: ComponentSets,
  options: { readonly types: string; readonly native: boolean },
): Output[] {
  const at = (file: string): string => path.posix.join(dir, file);
  const production = "process.env.EXPO_PUBLIC_APP_ENV === 'production'";
  const cases = sets.shipped.map((tag) => {
    const load = `require('./catalogs/${tag}.json') as CompiledCatalog`;
    return `    case '${tag}':\n      return ${isPseudo(tag) ? `${production} ? undefined : ${load}` : load};`;
  });
  const data = sets.shipped.map((tag) => {
    const lines = localeData(tag).map((id) => `      require('${id}');`);
    return `    case '${tag}':\n${lines.join('\n')}\n      return;`;
  });
  const userFacing = sets.shipped.filter((tag) => !isPseudo(tag));
  const expo = {
    supportedLocales: userFacing,
    locales: options.native ? Object.fromEntries(userFacing.map((tag) => [tag, `./native-strings/${tag}.json`])) : {},
  };
  return [
    { file: at('src/utils/i18n/locales.ts'), content: localesModule(sets), kind: 'committed' },
    { file: at('src/utils/i18n/messages.d.ts'), content: options.types, kind: 'committed' },
    {
      file: at('src/utils/i18n/catalogs.ts'),
      content: [
        HEADER,
        "import type { CompiledCatalog } from '@galanov-and-co/i18n';",
        '',
        '/** The active language\'s compiled catalog, loaded when first asked for; the pseudo-locales never in production. */',
        'export function loadCatalog(locale: string): CompiledCatalog | undefined {',
        '  switch (locale) {',
        ...cases,
        '    default:',
        '      return undefined;',
        '  }',
        '}',
        '',
      ].join('\n'),
      kind: 'committed',
    },
    {
      file: at('src/utils/i18n/intl-data.ts'),
      content: [
        HEADER,
        '/** Registers the FormatJS data of the active language only; import the ./react-native entry first. */',
        'export function loadIntlData(locale: string): void {',
        '  switch (locale) {',
        ...data,
        '  }',
        '}',
        '',
      ].join('\n'),
      kind: 'committed',
    },
    { file: at('expo-locales.json'), content: `${JSON.stringify(expo, null, 2)}\n`, kind: 'committed' },
  ];
}
