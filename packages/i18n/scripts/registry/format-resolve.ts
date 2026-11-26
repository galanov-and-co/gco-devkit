/**
 * Whether the pinned FormatJS resolves a `format_locale` tag exactly (decision 78): the rule `source.ts` holds a
 * `format_locale` outside the registry to, and `test/registry/resolve.ts` reads.
 *
 * Per format class, the `locale-data` file the tag's `localeChain` reads first is registered from this package's own
 * FormatJS install (its devDependencies), then a formatter is constructed for the tag. The tag resolves exactly when
 * `resolvedOptions().locale` equals it with the Unicode extension keys the class does not take removed; a `-u-nu-` value
 * stays in that locale only when it is the class's `numberingSystem`. ListFormat takes no key, so `en-u-nu-mtei`
 * resolves there as `en`.
 *
 * `hasFormatJsData` is the mask's second input: whether the install or a carried file has a set's data for a code.
 *
 * Build and test time only: it reads `node_modules`, so it runs where the devDependencies are installed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { carriedDataFile } from '../../src/build/carried-data.ts';
import type { FormatDataSet } from '../../src/registry/sets.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(packageRoot, 'package.json'));

interface Formatter {
  resolvedOptions(): { locale: string };
}
type FormatClass = (new (locale: string) => Formatter) & {
  __addLocaleData(...data: unknown[]): void;
  __addTZData?(data: unknown): void;
};

/** Each format class, its package, how its `.` export exposes it, and the extension keys it takes (ECMA-402). */
export const FORMAT_CLASSES = [
  { name: 'NumberFormat', set: 'number', pkg: '@formatjs/intl-numberformat', named: true, keys: ['nu'] },
  { name: 'DateTimeFormat', set: 'date', pkg: '@formatjs/intl-datetimeformat', named: true, keys: ['ca', 'hc', 'nu'] },
  { name: 'RelativeTimeFormat', set: 'relativeTime', pkg: '@formatjs/intl-relativetimeformat', named: false, keys: ['nu'] },
  { name: 'ListFormat', set: 'list', pkg: '@formatjs/intl-listformat', named: false, keys: [] },
] as const satisfies readonly { name: string; set: FormatDataSet; pkg: string; named: boolean; keys: readonly string[] }[];

/** `tag`, its truncations, then its canonical form's: `shared/format-data.ts`' `localeChain`. */
function localeChain(tag: string): string[] {
  const out: string[] = [];
  for (const form of new Set([tag, ...Intl.getCanonicalLocales(tag)])) {
    for (let cut = form; cut !== ''; cut = cut.slice(0, Math.max(cut.lastIndexOf('-'), 0))) out.push(cut);
  }
  return out;
}

/** `tag` and its canonical form, each cut back while the cut drops no script subtag: `mni-Mtei` never reads `mni.js`. */
function scriptKeepingChain(tag: string): string[] {
  const out: string[] = [];
  for (const form of new Set([tag, ...Intl.getCanonicalLocales(tag)])) {
    for (let cut = form; cut !== ''; ) {
      out.push(cut);
      const at = Math.max(cut.lastIndexOf('-'), 0);
      if (/^[A-Za-z]{4}$/.test(cut.slice(at + 1)) && at > 0) break;
      cut = cut.slice(0, at);
    }
  }
  return out;
}

/**
 * Whether `code` has FormatJS data for `set` (the mask's second input, decision 78): the installed package's
 * `locale-data` file for the code or its canonical alias, a truncation that drops no script, or a carried file.
 */
export function hasFormatJsData(code: string, set: FormatDataSet): boolean {
  const { pkg } = FORMAT_CLASSES.find((each) => each.set === set)!;
  const dir = path.join(installOf(pkg), 'locale-data');
  return scriptKeepingChain(code).some((candidate) => existsSync(path.join(dir, `${candidate}.js`)) || carriedDataFile(pkg, candidate) !== undefined);
}

/** `tag` with its `-u-` keywords limited to `keys`. */
function withKeys(tag: string, keys: readonly string[]): string {
  const [base = tag, extension] = tag.split('-u-');
  if (extension === undefined) return tag;
  const parts = extension.split('-');
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [key = '', value = ''] = [parts[i], parts[i + 1]];
    if (keys.includes(key)) kept.push(key, value);
  }
  return kept.length === 0 ? base : `${base}-u-${kept.join('-')}`;
}

/** The directory of `pkg`'s install, as this package resolves it. */
const installOf = (pkg: string): string => path.join(packageRoot, 'node_modules', pkg);

const classes = new Map<string, FormatClass>();

function classOf({ name, pkg, named }: (typeof FORMAT_CLASSES)[number]): FormatClass {
  let Class = classes.get(pkg);
  if (Class === undefined) {
    const module = require(pkg) as Record<string, unknown>;
    Class = (named ? module[name] : module['default']) as FormatClass;
    if (name === 'DateTimeFormat') {
      let zones: unknown;
      const golden = path.join(installOf(pkg), 'add-golden-tz.js');
      vm.runInNewContext(readFileSync(golden, 'utf8'), { Intl: { DateTimeFormat: { __addTZData: (data: unknown) => (zones = data) } } });
      Class.__addTZData?.(zones);
    }
    classes.set(pkg, Class);
  }
  return Class;
}

const refusals = new Map<string, readonly string[]>();

/**
 * Why the pinned FormatJS does not resolve `tag` exactly, one line per format class that does not; empty when every
 * class does. A tag that is not BCP 47 is refused as such.
 */
export function formatLocaleRefusals(tag: string): readonly string[] {
  const known = refusals.get(tag);
  if (known !== undefined) return known;
  try {
    Intl.getCanonicalLocales(tag);
  } catch {
    return ['not a BCP 47 tag'];
  }
  const why: string[] = [];
  for (const each of FORMAT_CLASSES) {
    const dir = path.join(installOf(each.pkg), 'locale-data');
    const file = localeChain(tag)
      .map((candidate) => path.join(dir, `${candidate}.js`))
      .find((candidate) => existsSync(candidate));
    if (file === undefined) {
      why.push(`${each.name}: no locale-data file on ${tag}'s chain`);
      continue;
    }
    const Class = classOf(each);
    const payload: unknown[] = [];
    vm.runInNewContext(readFileSync(file, 'utf8'), {
      Intl: { [each.name]: { __addLocaleData: (...data: unknown[]) => payload.push(...data) } },
    });
    Class.__addLocaleData(...payload);
    const { locale } = new Class(tag).resolvedOptions();
    const want = withKeys(tag, each.keys);
    if (locale !== want) why.push(`${each.name} resolves ${locale}, not ${want}`);
  }
  refusals.set(tag, why);
  return why;
}
