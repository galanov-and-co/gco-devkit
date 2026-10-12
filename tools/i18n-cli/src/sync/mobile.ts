/**
 * A mobile (Expo) component's surfaces: its locales, the lazy `switch` of catalog `require`s, the `Intl` data loader
 * for the active language, the OS strings (`native.ios.*` and `native.android.*` keys) and the Expo locale config.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  MOBILE_DATA_PACKAGES,
  MOBILE_DATE_PACKAGE,
  MOBILE_PLURAL_PACKAGE,
  mobileDataFile,
  mobileLocaleData,
  mobilePluralData,
  pluralLookupPath,
} from '@galanov-and-co/i18n/build';
import { hasOtherOnlyPlurals } from '@galanov-and-co/i18n/registry';
import type { ComponentSets } from '@galanov-and-co/i18n/registry';

import { HEADER, isPseudo, localesModule } from './output.js';
import type { Output } from './output.js';

const require = createRequire(import.meta.url);

/** Resolves a module id to a file, throwing when there is none: the tool's own install's `require.resolve` by default. */
export type Resolve = (id: string) => string;

export const DATE_PACKAGE = MOBILE_DATE_PACKAGE;

export const PLURAL_PACKAGE = MOBILE_PLURAL_PACKAGE;

export { pluralLookupPath };

/**
 * The plural `locale-data` files `intl-data.ts` requires for `tag`, as `@galanov-and-co/i18n/build` chooses them
 * from the tool's own FormatJS install: its own, and that of the locale its numbers and relative times format as.
 */
export const pluralDataFiles = (tag: string): string[] => mobilePluralData(tag, require.resolve);

/** Every `locale-data` file `intl-data.ts` requires for `tag`: the package's choice, from the tool's own install. */
export const localeData = (tag: string): string[] => mobileLocaleData(tag, require.resolve);

/** The date `locale-data` file `intl-data.ts` requires for `tag`, e.g. `@formatjs/intl-datetimeformat/locale-data/ps.js`. */
export const dateData = (tag: string): string | undefined => mobileDataFile({ pkg: DATE_PACKAGE, set: 'date', tag }, require.resolve);

/** The plural `locale-data` file `intl-data.ts` requires for `tag`, e.g. `@formatjs/intl-pluralrules/locale-data/uz.js` for `uz-Cyrl`. */
export const pluralData = (tag: string): string | undefined => mobileDataFile({ pkg: PLURAL_PACKAGE, set: 'number', tag }, require.resolve);

/**
 * The FormatJS packages `resolve` finds no `locale-data` file for along `tag`'s chain, which `intl-data.ts` would then
 * leave out. `@formatjs/intl-pluralrules` is exempt for a `plurals: other` language: CLDR has no rules for it, and the
 * package has no file.
 */
export const missingData = (tag: string, resolve: Resolve = require.resolve): string[] =>
  MOBILE_DATA_PACKAGES.filter(([pkg, set]) => mobileDataFile({ pkg, set, tag }, resolve) === undefined)
    .map(([pkg]) => pkg)
    .filter((pkg) => !(pkg === PLURAL_PACKAGE && hasOtherOnlyPlurals(tag)));

export const NATIVE = /^native\.(ios|android)\.(.+)$/;

export function mobileOutputs(
  dir: string,
  sets: ComponentSets,
  options: { readonly types: string; readonly native: boolean; readonly resolve?: Resolve },
): Output[] {
  const at = (file: string): string => path.posix.join(dir, file);
  const production = "process.env.EXPO_PUBLIC_APP_ENV === 'production'";
  const cases = sets.shipped.map((tag) => {
    const load = `require('./catalogs/${tag}.json') as CompiledCatalog`;
    return `    case '${tag}':\n      return ${isPseudo(tag) ? `${production} ? undefined : ${load}` : load};`;
  });
  const data = sets.shipped.map((tag) => {
    const lines = (options.resolve === undefined ? localeData(tag) : mobileLocaleData(tag, options.resolve)).map((id) => `      require('${id}');`);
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
