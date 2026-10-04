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

/** The FormatJS packages the `./react-native` entry installs, and the data set each resolves its locale by. */
const PACKAGES = [
  ['@formatjs/intl-pluralrules', 'number'],
  ['@formatjs/intl-numberformat', 'number'],
  [DATE_PACKAGE, 'date'],
  ['@formatjs/intl-relativetimeformat', 'relativeTime'],
  ['@formatjs/intl-listformat', 'list'],
] as const;

/**
 * The `locale-data` file `pkg` loads for `tag`: the first along its format locale's `localeChain` that exists, the
 * lookup web and Worker data take (`kmr` reads `ku.js`, its canonical alias's; gco-devkit#652). A pseudo tag goes by
 * its own tag too, as the runtime formats it: FormatJS looks `ar-XB` up as `ar`, never as its English source.
 */
function dataFile(pkg: string, set: (typeof PACKAGES)[number][1], tag: string, resolve: Resolve = require.resolve): string | undefined {
  for (const candidate of new Set([...localeChain(resolveFormatLocale(tag, set)), ...localeChain(tag)])) {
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

const localeData = (tag: string): string[] =>
  PACKAGES.flatMap(([pkg, set]) => {
    const id = dataFile(pkg, set, tag);
    return id === undefined ? [] : [id];
  });

/** The date `locale-data` file `intl-data.ts` requires for `tag`, e.g. `@formatjs/intl-datetimeformat/locale-data/ps.js`. */
export const dateData = (tag: string): string | undefined => dataFile(DATE_PACKAGE, 'date', tag);

/**
 * The FormatJS packages `resolve` finds no `locale-data` file for along `tag`'s chain, which `intl-data.ts` would then
 * leave out. `@formatjs/intl-pluralrules` is exempt for a `plurals: other` language: CLDR has no rules for it, and the
 * package has no file.
 */
export const missingData = (tag: string, resolve: Resolve = require.resolve): string[] =>
  PACKAGES.filter(([pkg, set]) => dataFile(pkg, set, tag, resolve) === undefined)
    .map(([pkg]) => pkg)
    .filter((pkg) => !(pkg === '@formatjs/intl-pluralrules' && hasOtherOnlyPlurals(tag)));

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
