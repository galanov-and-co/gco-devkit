/**
 * The Versions row: the running tool must be the one the product installed, and each installed
 * `@galanov-and-co/i18n` must read the catalogs the tool compiles: the same major, and no older a minor (the same minor
 * on 0.x). The installed version (the pnpm lockfile's resolution) stands for the product's pin; a product with nothing
 * installed yet has nothing to compare.
 *
 * A component that ships haw or ps also needs `@formatjs/intl-datetimeformat` 7.8.0 or later (packages/i18n README,
 * "Use intl-datetimeformat 7.8.0 or later"). Below it the language fails at runtime: in the app although
 * `intl-data.ts`'s requires resolve, in a Worker's `catalogFor` and in a browser's data module. So the tool refuses the
 * pair rather than let the component degrade. Every type loads these two languages' date data through FormatJS, from
 * the same locale `dateData` names. The version read is the nearest install from the component's directory up to the
 * product root.
 *
 * A mobile app that ships a language `dateData` finds no file for is refused too (gco-devkit#652): today kmr, which
 * i18n's own lookup reads as ku.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { ResolvedSets } from '@galanov-and-co/i18n/registry';

import type { Problem } from '../problem.js';
import { SPEC_FILE } from '../product.js';
import type { Product } from '../product.js';
import { DATE_PACKAGE, dateData } from '../sync/mobile.js';

const require = createRequire(import.meta.url);

const versionAt = (file: string): string | undefined =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version : undefined;

/** The version in the nearest package.json named `name` above a resolved entry file (i18n exports no `./package.json`). */
function packageVersion(entry: string, name: string): string {
  for (let dir = path.dirname(entry); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string };
    if (pkg.name === name) return pkg.version ?? '';
  }
  throw new Error(`no ${name} package.json above ${entry}`);
}

export const TOOL = { name: '@galanov-and-co/i18n-tool', version: versionAt(require.resolve('../../package.json')) ?? '' };
export const RUNTIME = {
  name: '@galanov-and-co/i18n',
  version: packageVersion(require.resolve('@galanov-and-co/i18n/build'), '@galanov-and-co/i18n'),
};

/** Whether a runtime at `installed` reads what one at `compiled` wrote: semver-compatible, and not older. */
export function readsCatalogsOf(installed: string, compiled: string): boolean {
  const [major, minor] = installed.split('.').map(Number);
  const [cMajor, cMinor] = compiled.split('.').map(Number);
  if (major === undefined || minor === undefined || cMajor === undefined || cMinor === undefined) return false;
  if (major !== cMajor) return false;
  return major === 0 ? minor === cMinor : minor >= cMinor;
}

/** The date data that fails below 7.8.0, measured at 7.5.2, and why; each runtime then throws its own error. */
const NEEDS_7_8 = new Map([
  [`${DATE_PACKAGE}/locale-data/haw.js`, "haw's date data throws when it is registered"],
  [`${DATE_PACKAGE}/locale-data/ps.js`, "ps's date data defaults to the Persian calendar, which those releases cannot format"],
]);

const below7_8 = (version: string): boolean => {
  const [major = Number.NaN, minor = Number.NaN] = version.split('.').map((part) => Number.parseInt(part, 10));
  return major < 7 || (major === 7 && minor < 8);
};

const and = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) as string}`;

/** The Versions row. `sets` are the resolved spec's, when it resolves: the date-data check needs what each component ships. */
export function versionProblems(product: Product, sets?: ResolvedSets): Problem[] {
  const problems: Problem[] = [];
  const installed = (dir: string, name: string): string | undefined =>
    versionAt(path.join(product.root, dir, 'node_modules', name, 'package.json'));
  const tool = installed('.', TOOL.name);
  if (tool !== undefined && tool !== TOOL.version) {
    problems.push({
      file: 'package.json',
      key: TOOL.name,
      problem: `this is gco-i18n ${TOOL.version}; the product installed ${tool}.`,
      fix: 'run the product\'s own tool: pnpm install, then pnpm exec gco-i18n.',
    });
  }
  for (const dir of ['.', ...product.components.map((c) => c.path)]) {
    const runtime = installed(dir, RUNTIME.name);
    if (runtime !== undefined && !readsCatalogsOf(runtime, RUNTIME.version)) {
      problems.push({
        file: path.posix.join(dir, 'package.json'),
        key: RUNTIME.name,
        problem: `installed ${runtime}; gco-i18n ${TOOL.version} compiles for ${RUNTIME.version}.`,
        fix: `install ${RUNTIME.name} ^${RUNTIME.version} there, or the gco-i18n release built on ${runtime}.`,
      });
    }
  }
  /** The install a component resolves: the first from its directory up to the product root, as Node and Metro look. */
  const nearest = (from: string): { dir: string; version: string } | undefined => {
    for (let dir = from; ; dir = path.posix.dirname(dir)) {
      const version = installed(dir, DATE_PACKAGE);
      if (version !== undefined) return { dir, version };
      // `dirname` of `/` is `/`: stop there too, though the Spec row refuses an absolute path.
      if (dir === '.' || path.posix.dirname(dir) === dir) return undefined;
    }
  };
  // Components that resolve the same install share one refusal, naming what any of them ships.
  const refused = new Map<string, { version: string; languages: Set<string> }>();
  for (const component of product.components) {
    const shipped = sets?.components[component.name]?.shipped ?? [];
    // An app's intl-data.ts registers the date file dateData() finds, which misses an alias i18n's own lookup follows
    // (kmr to ku): refuse the language rather than write an app that cannot format its dates. Web and Worker read
    // through i18n, whose writeFormatData throws when it finds no file (gco-devkit#652).
    if (component.type === 'mobile') {
      for (const tag of shipped.filter((t) => dateData(t) === undefined)) {
        problems.push({
          file: SPEC_FILE,
          key: `components.${component.name}.i18n`,
          language: tag,
          problem: `${component.name} (mobile) ships ${tag}, but its date-data lookup finds no ${DATE_PACKAGE} file for it (gco-devkit#652).`,
          fix: `stop ${component.name} shipping ${tag} until gco-devkit#652 lands: take ${tag} out of its add, or lower its maxTier below ${tag}'s tier.`,
        });
      }
    }
    const failing = shipped.filter((tag) => NEEDS_7_8.has(dateData(tag) ?? ''));
    if (failing.length === 0) continue;
    const found = nearest(component.path);
    if (found === undefined || !below7_8(found.version)) continue;
    const entry = refused.get(found.dir) ?? { version: found.version, languages: new Set<string>() };
    for (const tag of failing) entry.languages.add(tag);
    refused.set(found.dir, entry);
  }
  for (const [dir, { version, languages }] of refused) {
    const failing = [...languages].sort();
    const reasons = [...new Set(failing.map((tag) => NEEDS_7_8.get(dateData(tag) as string) as string))];
    problems.push({
      file: path.posix.join(dir, 'package.json'),
      key: DATE_PACKAGE,
      problem: `installed ${version}; ${and(failing)} cannot format dates below 7.8.0: ${reasons.join('; ')}.`,
      fix: `use intl-datetimeformat 7.8.0 or later: install ${DATE_PACKAGE} ^7.8.0 there.`,
    });
  }
  return problems;
}
