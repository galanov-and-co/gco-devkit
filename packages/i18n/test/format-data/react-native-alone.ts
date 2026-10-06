/**
 * A mobile app's cold start in one language, in a fresh realm: the `./react-native` entry, then that language's
 * FormatJS data and no other's, then the package's formatters. The data files are the ones the loader `gco-i18n sync`
 * generates requires for the language (`tools/i18n-cli/src/sync/mobile.ts`): plural rules along the lookup path, for
 * the language and for the locale its numbers and relative times format as, and each formatter along its format
 * locale's chain and then the tag's own.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script, createContext } from 'node:vm';

import { build } from 'esbuild';

import { resolveFormatLocale } from '../../src/registry/format-locale.ts';
import { localeChain } from '../../src/shared/format-data.ts';

const require = createRequire(import.meta.url);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const FORMATTERS = [
  ['intl-numberformat', 'number'],
  ['intl-datetimeformat', 'date'],
  ['intl-relativetimeformat', 'relativeTime'],
  ['intl-listformat', 'list'],
] as const;

function truncations(tag: string): string[] {
  const out: string[] = [];
  for (let cut = tag; cut !== ''; cut = cut.slice(0, Math.max(cut.lastIndexOf('-'), 0))) out.push(cut);
  return out;
}

function firstFile(pkg: string, candidates: Iterable<string>): string[] {
  for (const candidate of candidates) {
    try {
      return [require.resolve(`@formatjs/${pkg}/locale-data/${candidate}.js`)];
    } catch {
      // FormatJS has no such file; try the next candidate.
    }
  }
  return [];
}

function pluralFile(tag: string): string[] {
  const canonical = new Intl.Locale(Intl.getCanonicalLocales(tag)[0] as string);
  return firstFile('intl-pluralrules', [...truncations(canonical.minimize().baseName), ...truncations(canonical.baseName)]);
}

/** The locale-data files a generated loader requires for `tag`; none of a package FormatJS has no file in for it. */
export function dataFiles(tag: string): string[] {
  const plurals = [tag, resolveFormatLocale(tag, 'number'), resolveFormatLocale(tag, 'relativeTime')].flatMap(pluralFile);
  return [
    ...new Set(plurals),
    ...FORMATTERS.flatMap(([pkg, set]) => firstFile(pkg, [...localeChain(resolveFormatLocale(tag, set)), ...localeChain(tag)])),
  ];
}

/** The `./react-native` entry and the `.` entry as one script, which leaves the `.` entry's exports on `globalThis.i18n`. */
export async function bundleEntries(): Promise<Script> {
  const built = await build({
    stdin: {
      contents: "import './src/react-native/index.ts';\nimport * as i18n from './src/index.ts';\nglobalThis.i18n = i18n;\n",
      resolveDir: packageRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    // The package's `sideEffects` names the built entry; the source entry is imported for its side effects all the same.
    ignoreAnnotations: true,
    write: false,
    logLevel: 'silent',
  });
  return new Script(built.outputFiles[0]?.text ?? '');
}

/** What the app's formatters print for one language; a call that throws prints `(threw …)`. */
export type Printed = Record<'polyfilled' | 'asserted' | 'plural' | 'number' | 'currencyName' | 'date' | 'relativeTime' | 'relativeTimeOne' | 'list', string>;

const PRINT = `(function (tag) {
  var P = globalThis.i18n;
  var locale = P.toLocaleTag(tag);
  function attempt(make) { try { return String(make()); } catch (e) { return '(threw ' + String(e) + ')'; } }
  return JSON.stringify({
    polyfilled: ['PluralRules', 'NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'ListFormat'].filter(function (api) { return Intl[api].polyfilled === true; }).join(' '),
    asserted: attempt(function () { P.assertIntlCapabilities([locale]); return 'passes'; }),
    plural: attempt(function () { return [0, 1, 2, 3, 5, 11, 21, 100, 1.5].map(function (n) { return P.pluralRuleFor(tag).select(n); }).join(' '); }),
    number: attempt(function () { return P.formatNumber(1234567.891, locale); }),
    currencyName: attempt(function () { return P.formatNumber(3, locale, { style: 'currency', currency: 'USD', currencyDisplay: 'name' }); }),
    date: attempt(function () { return P.formatDate(new Date(Date.UTC(2026, 0, 15, 12)), locale, { dateStyle: 'long', timeZone: 'UTC', calendar: 'gregory' }); }),
    relativeTime: attempt(function () { return P.formatRelativeTime({ value: 3, unit: 'day' }, locale); }),
    relativeTimeOne: attempt(function () { return P.formatRelativeTime({ value: 1, unit: 'day' }, locale); }),
    list: attempt(function () { return P.formatList(['A', 'B', 'C'], locale); }),
  });
})`;

const scripts = new Map<string, Script>();
function script(file: string): Script {
  let compiled = scripts.get(file);
  if (compiled === undefined) scripts.set(file, (compiled = new Script(readFileSync(file, 'utf8'), { filename: file })));
  return compiled;
}

/**
 * `tag`'s formatters in a fresh realm that ran `entries`, then the data of each of `first` (a session that started in
 * another language), then `tag`'s.
 */
export function printIn(entries: Script, tag: string, first: readonly string[] = []): Printed {
  const context = createContext({});
  entries.runInContext(context);
  for (const file of [...first, tag].flatMap(dataFiles)) script(file).runInContext(context);
  return JSON.parse(new Script(`${PRINT}(${JSON.stringify(tag)})`).runInContext(context) as string) as Printed;
}
