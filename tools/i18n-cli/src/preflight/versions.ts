/**
 * The Versions row: the running tool must be the one the product resolves, and each installed
 * `@galanov-and-co/i18n` must read the catalogs the tool compiles: the same major, and no older a minor (the same minor
 * on 0.x). The installed version (the pnpm lockfile's resolution) stands for the product's pin; a product with nothing
 * installed yet has nothing to compare.
 *
 * A web page or a Worker loads FormatJS data sync writes, with the classes of its own install. sync writes that data
 * from the component's own install when it resolves every package the component gets data for (formatjs.ts), so data
 * and classes are one release. That install's `@formatjs/intl-datetimeformat` must still be 7.8.0 or later when the
 * component gets date data (`DATE_FLOOR`): below it, sync cannot write every language's date data (ps's Persian
 * calendar throws), or writes far larger data. A component that does not resolve them all gets the
 * tool's own install's data, and then needs its installs at least as new as that release (`WRITTEN`), for every package
 * whose data it gets: today `@formatjs/intl-datetimeformat` and `@formatjs/intl-numberformat`. It must also declare or
 * install every FormatJS package whose data it gets, whatever the set (decisions.md PD-110): a package named in the
 * component's own `dependencies` or `devDependencies` passes while it is not installed (before the first install, as
 * `create-gco-app` syncs a product before installing it, or under a filtered install such as the template
 * Dockerfile's), and one neither declared nor installed is refused. A declaration counts only in the component's own
 * package.json. When a package it gets data for is not installed, a package.json that cannot be read as a JSON object
 * is refused with its file; a dangling symlink counts as no package.json. A component that gets none is not checked.
 *
 * A mobile app registers its own install's locale-data, so data and runtime match. Only haw and ps fail there, below
 * `@formatjs/intl-datetimeformat` 7.8.0 (packages/i18n README, "Below intl-datetimeformat 7.8.0"): haw's
 * date data throws when registered, and ps's defaults to a calendar those releases cannot format.
 *
 * The version read is the nearest install from the component's directory up to the filesystem root, as Node resolves
 * it, and components on the same install share one refusal per package.
 *
 * A mobile app is refused a language for which its FormatJS has no `locale-data` file in a package the app needs it
 * from (`missingData`), unless `@galanov-and-co/i18n` carries that language's file: `intl-data.ts` would leave the file
 * out, and the app would fail at runtime. Its FormatJS is its own install when it resolves every package, and the
 * tool's otherwise, as sync chooses the files.
 *
 * A language whose data comes from a file `@galanov-and-co/i18n` carries (gn, pap, ts, tpi; decision 78) is data an
 * older FormatJS wrote, loaded by the component's newer classes, and FormatJS has changed its data shape inside a
 * major before. So for each carried payload a component gets, the payload is registered into the FormatJS class the
 * component installs, and that class formats one fixed sample in the language; any throw is refused, naming the
 * language, the package and the installed version (`carriedProblems`). The fix names every FormatJS package the
 * component needs, each at the release i18n tests the carried data on (`tested`). A component that resolves no install
 * of the package yet is not checked.
 */
import { dropFormatData, registerFormatData } from '@galanov-and-co/i18n';
import type { FormatJsClass } from '@galanov-and-co/i18n';
import { carriedPayload } from '@galanov-and-co/i18n/build';
import { resolveFormatLocale } from '@galanov-and-co/i18n/registry';
import type { FormatDataSet, ResolvedSets } from '@galanov-and-co/i18n/registry';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { SET_PACKAGES, formatJsFrom, needed, resolveFrom, writes } from '../formatjs.js';
import type { Problem } from '../problem.js';
import { SPEC_FILE } from '../product.js';
import type { Component, Product } from '../product.js';
import { DATE_PACKAGE, dateData, missingData } from '../sync/mobile.js';
import type { Resolve } from '../sync/mobile.js';
import { pathOutside } from './spec.js';

const require = createRequire(import.meta.url);

const versionAt = (file: string): string | undefined =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version : undefined;

interface Manifest {
  readonly name?: string;
  readonly version?: string;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

/** The nearest package.json named `name` above a resolved entry file (i18n exports no `./package.json`). */
function manifestAbove(entry: string, name: string): Manifest {
  for (let dir = path.dirname(entry); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
    if (pkg.name === name) return pkg;
  }
  throw new Error(`no ${name} package.json above ${entry}`);
}

const packageVersion = (entry: string, name: string): string => manifestAbove(entry, name).version ?? '';

export const TOOL = { name: '@galanov-and-co/i18n-cli', version: versionAt(require.resolve('../../package.json')) ?? '' };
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

/**
 * The date data that fails below 7.8.0, measured at 7.5.2, and why; each runtime then throws its own error. 7.8.0 is
 * also the floor of a web page's or a Worker's own date install, the release sync writes its date data from.
 */
const NEEDS_7_8 = new Map([
  [`${DATE_PACKAGE}/locale-data/haw.js`, "haw's date data throws when it is registered"],
  [`${DATE_PACKAGE}/locale-data/ps.js`, "ps's date data defaults to the Persian calendar, which those releases cannot format"],
]);
const DATE_FLOOR = '7.8.0';

/** `a` older than `b`, comparing major, minor and patch as numbers. */
export function olderThan(a: string, b: string): boolean {
  const parts = (v: string): number[] => v.split('.').slice(0, 3).map((part) => Number.parseInt(part, 10));
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const [p = Number.NaN, q = Number.NaN] = [x[i], y[i]];
    if (Number.isNaN(p) || Number.isNaN(q)) return true;
    if (p !== q) return p < q;
  }
  return false;
}

/**
 * The FormatJS package each data set sync writes for a web page or a Worker comes through, and the release the tool's
 * own install has, which writes the data of a component that resolves no install of its own: the one i18n's
 * `writeFormatData` resolves by default. A component that gets a set's data must declare or install its package.
 */
const i18nRequire = createRequire(require.resolve('@galanov-and-co/i18n/build'));
export const DATA_PACKAGES: readonly { set: FormatDataSet; pkg: string; version: string }[] = SET_PACKAGES.map(([set, pkg]) => ({
  set,
  pkg,
  version: packageVersion(i18nRequire.resolve(pkg), pkg),
}));

/**
 * The release of `pkg` that `@galanov-and-co/i18n` tests its carried data on: the exact pin in the `devDependencies`
 * of the i18n the tool loads, whose carried files the check registers. Its published package.json keeps them.
 */
function tested(pkg: string): string {
  const pin = manifestAbove(require.resolve('@galanov-and-co/i18n/build'), RUNTIME.name).devDependencies?.[pkg];
  if (pin === undefined) throw new Error(`${RUNTIME.name} ${RUNTIME.version} pins no ${pkg} in its devDependencies`);
  return pin;
}

/**
 * The packages whose install must be at least the writer's release. A runtime older than that release may reject the
 * data: measured, 7.6.1 and earlier reject every date file 7.8.0 writes, and 9.4.0 and earlier reject 9.4.3's number
 * data for native-digit languages. So the floor is the writer's own version, whatever it is.
 */
export const WRITTEN = DATA_PACKAGES.filter(({ set }) => set === 'date' || set === 'number');

/**
 * The packages the package.json in `dir` names in `dependencies` or `devDependencies`, the two an install provides:
 * none when there is no package.json (a dangling symlink included), and why when there is one that is not a readable
 * JSON object.
 */
function declared(dir: string): { names: ReadonlySet<string> } | { unreadable: string } {
  const file = path.join(dir, 'package.json');
  if (!existsSync(file)) return { names: new Set() };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof SyntaxError) return { unreadable: 'is not valid JSON' };
    return { unreadable: `cannot be read (${(error as NodeJS.ErrnoException).code ?? String(error)})` };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { unreadable: 'is not a JSON object' };
  const names = new Set<string>();
  for (const field of ['dependencies', 'devDependencies']) {
    const deps = (json as Record<string, unknown>)[field];
    if (typeof deps !== 'object' || deps === null || Array.isArray(deps)) continue;
    for (const name of Object.keys(deps)) names.add(name);
  }
  return { names };
}

const and = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;

/** Per format set: its FormatJS class's name, how the package's `.` export exposes it, and the fixed sample it formats. */
const CARRIED_SAMPLES: Readonly<Record<FormatDataSet, { name: string; named: boolean; sample: (Class: never, locale: string) => string }>> = {
  number: { name: 'NumberFormat', named: true, sample: (C: new (l: string) => Intl.NumberFormat, l) => new C(l).format(1234.5) },
  date: {
    name: 'DateTimeFormat',
    named: true,
    sample: (C: new (l: string, o: Intl.DateTimeFormatOptions) => Intl.DateTimeFormat, l) =>
      new C(l, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(Date.UTC(2026, 0, 15)),
  },
  relativeTime: { name: 'RelativeTimeFormat', named: false, sample: (C: new (l: string) => Intl.RelativeTimeFormat, l) => new C(l).format(3, 'day') },
  list: { name: 'ListFormat', named: false, sample: (C: new (l: string) => Intl.ListFormat, l) => new C(l).format(['a', 'b', 'c']) },
};

/**
 * Why the FormatJS class at `dir`'s install of `pkg` cannot format `tag`'s carried `set` payload, or `undefined` when
 * it formats the sample. The registration is undone after, so the tool's own formatters are left as they were.
 */
export function carriedRefusal(dir: string, { tag, set, pkg, payload }: { tag: string; set: FormatDataSet; pkg: string; payload: readonly unknown[] }): string | undefined {
  const { name, named, sample } = CARRIED_SAMPLES[set];
  try {
    const module = createRequire(path.join(dir, 'noop.js'))(pkg) as Record<string, unknown>;
    const Class = (named ? module[name] : module['default']) as FormatJsClass;
    registerFormatData(tag, { [set]: payload }, { [set]: Class });
    sample(Class as never, resolveFormatLocale(tag, set));
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    dropFormatData(tag);
  }
}

/**
 * The Versions row. `sets` are the resolved spec's, when it resolves: the date-data check needs what each component
 * ships. `resolve` finds the tool's FormatJS `locale-data` files, for an app with no install of its own; tests pass a
 * fixture install's.
 */
export function versionProblems(product: Product, sets?: ResolvedSets, resolve?: Resolve): Problem[] {
  const problems: Problem[] = [];
  /**
   * The install `from` resolves: the first from that directory up to the filesystem root, as Node and Metro look, so
   * a product nested in a workspace takes the workspace's hoisted install. `dir` is relative to the product root.
   */
  const nearest = (from: string, pkg: string): { dir: string; version: string } | undefined => {
    for (let abs = path.resolve(product.root, from); ; abs = path.dirname(abs)) {
      const version = versionAt(path.join(abs, 'node_modules', pkg, 'package.json'));
      if (version !== undefined) return { dir: path.relative(product.root, abs).split(path.sep).join('/') || '.', version };
      if (path.dirname(abs) === abs) return undefined;
    }
  };
  /** The carried payloads `component` gets for `shipped` that its own FormatJS classes cannot format (`carriedRefusal`). */
  const carriedProblems = (component: Component, shipped: readonly string[], from: string | undefined): Problem[] => {
    const dir = path.resolve(product.root, component.path);
    const out: Problem[] = [];
    for (const [set, pkg] of SET_PACKAGES) {
      const found = nearest(component.path, pkg);
      if (found === undefined) continue;
      try {
        resolveFrom(dir)(pkg);
      } catch {
        continue;
      }
      for (const tag of shipped) {
        if (component.type !== 'mobile' && !writes(component.type, tag, set)) continue;
        const payload = carriedPayload(set, resolveFormatLocale(tag, set), from);
        const why = payload === undefined ? undefined : carriedRefusal(dir, { tag, set, pkg, payload });
        if (why === undefined) continue;
        // Every package the component needs, at the release i18n tests the carried data on: with all of them
        // installed, sync writes from the component's own install, so the writer's release no longer holds it.
        const pins = and(needed(component, shipped).map((name) => `${name} ${tested(name)}`));
        out.push({
          file: path.posix.join(found.dir, 'package.json'),
          key: pkg,
          language: tag,
          problem: `${component.name} ships ${tag}, whose ${set} data @galanov-and-co/i18n carries; the installed ${pkg} ${found.version} cannot format it (${why}).`,
          fix: `install ${pins} exactly there, or stop ${component.name} shipping ${tag}.`,
        });
      }
    }
    return out;
  };
  const tool = nearest('.', TOOL.name);
  if (tool !== undefined && tool.version !== TOOL.version) {
    problems.push({
      file: path.posix.join(tool.dir, 'package.json'),
      key: TOOL.name,
      problem: `this is gco-i18n ${TOOL.version}; the product resolves ${tool.version}.`,
      fix: 'run the product\'s own tool: pnpm install, then pnpm exec gco-i18n.',
    });
  }
  // The Spec row refuses a component path that leaves the product; walking up from it would read another tree's.
  const inside = product.components.filter((component) => pathOutside(component.path) === undefined);
  // i18n is what each component loads, from its directory up as Node resolves it, plus one installed at the product
  // root itself. An i18n at the product root is read there only; one above it is read only through a component that
  // loads it. Components that resolve the same install share one refusal.
  const runtimes = new Map<string, string>();
  const atRoot = versionAt(path.join(product.root, 'node_modules', RUNTIME.name, 'package.json'));
  if (atRoot !== undefined) runtimes.set('.', atRoot);
  for (const component of inside) {
    const found = nearest(component.path, RUNTIME.name);
    if (found !== undefined) runtimes.set(found.dir, found.version);
  }
  for (const [dir, runtime] of runtimes) {
    if (!readsCatalogsOf(runtime, RUNTIME.version)) {
      problems.push({
        file: path.posix.join(dir, 'package.json'),
        key: RUNTIME.name,
        problem: `installed ${runtime}; gco-i18n ${TOOL.version} compiles for ${RUNTIME.version}.`,
        fix: `install ${RUNTIME.name} ^${RUNTIME.version} there, or the gco-i18n release built on ${runtime}.`,
      });
    }
  }
  // Components that resolve the same install share one refusal per package, naming what any of them needs.
  interface Refusal {
    readonly dir: string;
    readonly pkg: string;
    readonly version: string;
    readonly set?: FormatDataSet;
    readonly writer?: string;
    readonly components: Set<string>;
    readonly languages: Set<string>;
    /** Web pages and Workers whose date data sync writes from this install. */
    readonly own: Set<string>;
  }
  const refused = new Map<string, Refusal>();
  const refuse = (found: { dir: string; version: string }, pkg: string, extra: Partial<Refusal>): Refusal => {
    const key = `${found.dir}\0${pkg}`;
    const entry = refused.get(key) ?? { ...found, pkg, components: new Set<string>(), languages: new Set<string>(), own: new Set<string>() };
    const merged = { ...entry, ...extra };
    refused.set(key, merged);
    return merged;
  };
  for (const component of inside) {
    const shipped = sets?.components[component.name]?.shipped ?? [];
    // sync reads the component's FormatJS from its own install when that resolves every package it needs (formatjs.ts).
    const from = formatJsFrom(product.root, component, shipped);
    problems.push(...carriedProblems(component, shipped, from));
    if (component.type === 'mobile') {
      for (const tag of shipped) {
        const missing = from === undefined ? missingData(tag, resolve) : missingData(tag, resolveFrom(from));
        if (missing.length === 0) continue;
        const whose = from === undefined ? "gco-i18n's FormatJS" : `the FormatJS ${component.name} installs`;
        problems.push({
          file: SPEC_FILE,
          key: `components.${component.name}.i18n`,
          language: tag,
          problem: `${component.name} (mobile) ships ${tag}, but ${whose} has no locale-data file for it in ${and(missing)}.`,
          fix:
            from === undefined
              ? `install a gco-i18n whose FormatJS has ${tag}'s data, or stop ${component.name} shipping ${tag}.`
              : `install a FormatJS release that has ${tag}'s data in ${component.path}, or stop ${component.name} shipping ${tag}.`,
        });
      }
      // The app registers its own install's locale-data, so data and runtime match; haw and ps still fail below 7.8.0.
      const failing = shipped.filter((tag) => NEEDS_7_8.has(dateData(tag) ?? ''));
      const found = failing.length === 0 ? undefined : nearest(component.path, DATE_PACKAGE);
      if (found !== undefined && olderThan(found.version, DATE_FLOOR)) {
        const entry = refuse(found, DATE_PACKAGE, {});
        for (const tag of failing) entry.languages.add(tag);
      }
      continue;
    }
    // A web page or a Worker loads the data sync wrote, with its own install's classes. Written from that install, they
    // match, and its date install is held to DATE_FLOOR. Written from the tool's, it must declare or install each
    // package it gets data for (decisions.md PD-110), and date and number at least at the tool's release.
    if (from !== undefined) {
      const found = shipped.some((tag) => writes(component.type, tag, 'date')) ? nearest(component.path, DATE_PACKAGE) : undefined;
      if (found !== undefined && olderThan(found.version, DATE_FLOOR)) refuse(found, DATE_PACKAGE, {}).own.add(component.name);
      continue;
    }
    let own: ReturnType<typeof declared> | undefined;
    let unreadableTold = false;
    for (const { set, pkg, version: writer } of DATA_PACKAGES) {
      const tags = shipped.filter((tag) => writes(component.type, tag, set));
      if (tags.length === 0) continue;
      const found = nearest(component.path, pkg);
      if (found === undefined) {
        // Declared but not installed: an install provides it, and date and number are then held to the floor.
        own ??= declared(path.resolve(product.root, component.path));
        if ('unreadable' in own) {
          // Once per component: what it declares is unknown until the file is repaired.
          const file = path.posix.join(component.path, 'package.json');
          if (!unreadableTold) {
            unreadableTold = true;
            problems.push({
              file,
              problem: `${own.unreadable}; gco-i18n reads it for the FormatJS packages ${component.name} declares.`,
              fix: `repair ${file} so it is a JSON object, then run gco-i18n again.`,
            });
          }
          continue;
        }
        if (own.names.has(pkg)) continue;
        const named = tags.length <= 3 ? and(tags) : `${tags.slice(0, 3).join(', ')} and ${tags.length - 3} more`;
        problems.push({
          file: path.posix.join(component.path, 'package.json'),
          key: pkg,
          problem: `not installed; ${component.name} loads the ${set} data sync writes for ${named}, which needs ${pkg}.`,
          fix: `install ${pkg} ^${writer} there.`,
        });
        continue;
      }
      if (!WRITTEN.some((w) => w.pkg === pkg) || !olderThan(found.version, writer)) continue;
      refuse(found, pkg, { set, writer }).components.add(component.name);
    }
  }
  for (const { dir, pkg, version, set, writer, components, languages, own } of refused.values()) {
    const clauses: string[] = [];
    const floors: string[] = [];
    if (own.size > 0) {
      clauses.push(`sync writes ${and([...own].map((name) => `${name}'s`))} date data from this install, which needs ${DATE_FLOOR} or later`);
      floors.push(DATE_FLOOR);
    }
    if (components.size > 0 && writer !== undefined && set !== undefined) {
      clauses.push(`${and([...components])} load${components.size === 1 ? 's' : ''} the ${set} data sync writes with ${writer}, which an older release may reject`);
      floors.push(writer);
    }
    if (languages.size > 0) {
      const failing = [...languages].sort();
      const reasons = [...new Set(failing.map((tag) => NEEDS_7_8.get(dateData(tag)!)!))];
      clauses.push(`${and(failing)} cannot format dates below ${DATE_FLOOR}: ${reasons.join('; ')}`);
      floors.push(DATE_FLOOR);
    }
    const floor = floors.reduce((a, b) => (olderThan(a, b) ? b : a));
    problems.push({
      file: path.posix.join(dir, 'package.json'),
      key: pkg,
      problem: `installed ${version}; ${clauses.join('; ')}.`,
      fix: `use ${pkg.slice('@formatjs/'.length)} ${floor} or later: install ${pkg} ^${floor} there.`,
    });
  }
  return problems;
}
