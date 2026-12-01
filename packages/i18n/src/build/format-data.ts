/// <reference types="node" />
/**
 * Format data under D13's option B (phase-7-cldr-data.md "Design"): the FormatJS data a runtime lacks, written for a
 * Worker (`/_i18n/intl/<tag>.json`, read by `catalogFor`) and a browser page (a module its island imports), and
 * registered in Node, where a build formats through FormatJS for the sets Node lacks.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { formatDataLanguage, formatDataSets } from '../registry/format-data-sets.js';
import { resolveFormatLocale } from '../registry/format-locale.js';
import { BROWSER_ALLOWLIST, getPseudoLocale } from '../registry/languages.js';
import { FORMAT_DATA_SETS } from '../registry/sets.js';
import type { FormatDataSet } from '../registry/sets.js';
import { I18nError } from '../shared/errors.js';
import { UTC_ALIAS } from '../shared/format/date.js';
import { KEPT_DATE_OPTIONS } from '../shared/format/kept-dates.js';
import { localeChain, registerFormatData } from '../shared/format-data.js';
import type { FormatData, FormatJsClasses } from '../shared/format-data.js';
import { toLocaleTag } from '../shared/locale.js';
import { assertNoRootPattern } from '../shared/root-pattern.js';
import { carriedDataFile } from './carried-data.js';

/**
 * The file name, without extension, a browser page's FormatJS time-zone data is written under beside its format data
 * (decisions.md PD-88). No language tag starts with `_`.
 */
const TIME_ZONE_DATA_FILE = '_tz';

/**
 * Created on first use, not at import: a consumer whose tests import `./build` under Jest, as the scaffolded mobile
 * app does, sees `import.meta.url` as null, and `createRequire(null)` throws.
 */
let require: NodeJS.Require | undefined;

/** The nearest `node_modules/<pkg>` from `dir` up that holds a package.json, as its real path; undefined for none. */
function nearestInstall(dir: string, pkg: string): string | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    const install = path.join(at, 'node_modules', pkg);
    if (existsSync(path.join(install, 'package.json'))) return realpathSync(install);
    if (path.dirname(at) === at) return undefined;
  }
}

/**
 * Resolves FormatJS ids by default as Node does from this package's own install. From `from`, a directory, it takes a
 * file only inside the nearest install of the id's package from there up, as a bundler resolves it: never through
 * `NODE_PATH`, which pnpm sets for every bin it runs, or a global path. A component's data read from its own install
 * is what its own FormatJS classes load.
 *
 * @throws Error with code `MODULE_NOT_FOUND` when the id does not resolve so; Node's own error, such as
 * `ERR_PACKAGE_PATH_NOT_EXPORTED`, when the nearest install exists but does not export the id's subpath.
 */
function resolverFor(from: string | undefined): (id: string) => string {
  if (from === undefined) {
    const own = (require ??= createRequire(import.meta.url));
    return (id) => own.resolve(id);
  }
  const dir = path.resolve(from);
  const node = createRequire(path.join(dir, 'noop.js'));
  return (id) => {
    const pkg = id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/');
    const install = nearestInstall(dir, pkg);
    const file = install === undefined ? undefined : realpathSync(node.resolve(id));
    if (install === undefined || !file?.startsWith(install + path.sep)) {
      throw Object.assign(new Error(`Cannot find module '${id}' in an install from ${dir}`), { code: 'MODULE_NOT_FOUND' });
    }
    return file;
  };
}

/**
 * @throws I18nError when `set`'s FormatJS package does not resolve from `from` (`resolverFor`), naming the package and
 * the directory: `readPayload` would otherwise read no data and the set be refused as missing from FormatJS.
 */
function assertResolves(set: FormatDataSet, from: string | undefined): void {
  const { pkg } = PACKAGES[set];
  try {
    resolverFor(from)(pkg);
  } catch {
    const where = from === undefined ? `@galanov-and-co/i18n's own install` : path.resolve(from);
    throw new I18nError(`${pkg} does not resolve from ${where}; install it there to write its ${set} data`);
  }
}

/** Per set: the FormatJS package, its class's name, and how its `.` export exposes the class. */
const PACKAGES: Readonly<Record<FormatDataSet, { pkg: string; name: string; named: boolean }>> = {
  number: { pkg: '@formatjs/intl-numberformat', name: 'NumberFormat', named: true },
  date: { pkg: '@formatjs/intl-datetimeformat', name: 'DateTimeFormat', named: true },
  relativeTime: { pkg: '@formatjs/intl-relativetimeformat', name: 'RelativeTimeFormat', named: false },
  list: { pkg: '@formatjs/intl-listformat', name: 'ListFormat', named: false },
};

/** The file `readPayload` reads for `set` at `locale` from `from`'s install, and whether it is a carried one. */
function payloadFile(set: FormatDataSet, locale: string, from: string | undefined): { file: string; carried: boolean } | undefined {
  const { pkg } = PACKAGES[set];
  const resolve = resolverFor(from);
  const chain = localeChain(locale);
  for (const candidate of chain) {
    try {
      return { file: resolve(`${pkg}/locale-data/${candidate}.js`), carried: false };
    } catch {
      // Not in this install; try the next candidate.
    }
  }
  for (const candidate of chain) {
    const file = carriedDataFile(pkg, candidate);
    if (file !== undefined) return { file, carried: true };
  }
  return undefined;
}

/** The arguments a FormatJS `locale-data` file passes to `Intl.<name>.__addLocaleData`. */
function runPayload(file: string, name: string): unknown[] {
  const payload: unknown[] = [];
  const Intl = { [name]: { __addLocaleData: (...data: unknown[]) => payload.push(...data) } };
  vm.runInNewContext(readFileSync(file, 'utf8'), { Intl });
  return payload;
}

/**
 * The payload of the first FormatJS `locale-data/<tag>.js` along `locale`'s chain (`kmr` reads `ku.js`), as the
 * arguments that file passes to `__addLocaleData`; empty when there is none, which the chain check then refuses. No
 * entry exports it; tests read a locale's own data with it. FormatJS is resolved from `from` (`resolverFor`). Where
 * that install has no file on the chain, the first carried file along it is read (`carried-data.ts`, decision 78).
 */
export function readPayload(set: FormatDataSet, locale: string, from?: string): unknown[] {
  const found = payloadFile(set, locale, from);
  return found === undefined ? [] : runPayload(found.file, PACKAGES[set].name);
}

/**
 * The payload `readPayload` reads for `set` at `locale` when it is a carried file's (`carried-data.ts`, decision 78),
 * else `undefined`: what `gco-i18n`'s preflight registers into a component's own FormatJS classes and formats a
 * sample with, since a carried file was written by an older FormatJS than the classes that load it. Exported from
 * `./build`.
 */
export function carriedPayload(set: FormatDataSet, locale: string, from?: string): unknown[] | undefined {
  const found = payloadFile(set, locale, from);
  return found?.carried === true ? runPayload(found.file, PACKAGES[set].name) : undefined;
}

/**
 * FormatJS's time-zone data: the argument `@formatjs/intl-datetimeformat/add-<set>-tz.js` passes to
 * `DateTimeFormat.__addTZData` (decisions.md PD-88). No entry exports it. `golden` ships to browsers;
 * Node, which pays no bundle or isolate memory for it, adds `all`.
 *
 * FormatJS resolves `Africa/Abidjan`'s links (`Africa/Accra`, `Atlantic/Reykjavik` and the rest) to it. Before
 * intl-datetimeformat 7.9.0 neither set has an entry for it, so every one of them would be refused; there it gets
 * `Africa/Accra`'s rules, which match ICU's for Abidjan from 1890 to 2037.
 */
export function readTimeZoneData(set: 'golden' | 'all' = 'golden', from?: string): unknown {
  const file = resolverFor(from)(`@formatjs/intl-datetimeformat/add-${set}-tz.js`);
  let data: { zones: string[] } | undefined;
  const DateTimeFormat = { __addTZData: (value: { zones: string[] }) => (data = value) };
  vm.runInNewContext(readFileSync(file, 'utf8'), { Intl: { DateTimeFormat } });
  if (data === undefined) throw new I18nError(`${file} added no time-zone data`);
  const accra = data.zones.find((zone) => zone.startsWith('Africa/Accra|'));
  if (accra !== undefined && !data.zones.some((zone) => zone.startsWith('Africa/Abidjan|'))) {
    data.zones.push(`Africa/Abidjan|${accra.slice('Africa/Accra|'.length)}`);
  }
  return data;
}

/** Each of `sets` for `tag`, read as its resolved format locale's FormatJS data, from the FormatJS `from` resolves. */
export function readFormatData(tag: string, sets: readonly FormatDataSet[], from?: string): FormatData {
  return Object.fromEntries(sets.map((set) => [set, readPayload(set, resolveFormatLocale(tag, set), from)]));
}

/**
 * The sets a browser page in `tag` bundles: every set but those its resolved locale has on the allowlist (PD-44). A
 * pseudo page bundles its own language's (`ar-XB`: `ar`'s date and list; PD-108); any other tag goes as itself, so a
 * tag outside the registry (`pt-BR`) bundles every set.
 */
export function browserFormatDataSets(tag: string): readonly FormatDataSet[] {
  const code = getPseudoLocale(tag) === undefined ? tag : formatDataLanguage(tag);
  return FORMAT_DATA_SETS.filter((set) => !BROWSER_ALLOWLIST[resolveFormatLocale(code, set)]?.includes(set));
}

function browserModule(tag: string, data: FormatData, timeZones: boolean): string {
  const sets = Object.keys(data) as FormatDataSet[];
  const lines = [`// Generated by writeFormatData for ${tag}. Do not edit.`];
  if (sets.length === 0) return `${lines[0]}\nexport {};\n`;
  lines.push(`import { registerFormatData } from '@galanov-and-co/i18n';`);
  for (const set of sets) {
    const { pkg, name, named } = PACKAGES[set];
    lines.push(named ? `import { ${name} } from '${pkg}';` : `import ${name} from '${pkg}';`);
  }
  if (timeZones && sets.includes('date')) lines.push(`import './${TIME_ZONE_DATA_FILE}.js';`);
  const classes = sets.map((set) => `${set}: ${PACKAGES[set].name}`).join(', ');
  lines.push(`registerFormatData(${JSON.stringify(tag)}, ${JSON.stringify(data)}, { ${classes} });`);
  return `${lines.join('\n')}\n`;
}

export interface WriteFormatDataOptions {
  /** Browser only: the sets the page's islands format at runtime; default every set. */
  readonly sets?: readonly FormatDataSet[];
  /**
   * Browser only: bundle FormatJS's time-zone data (about 126 KB gzip) with a module that formats dates through
   * FormatJS, so its island formats a named zone with FormatJS's own zone name in the page's language. Without it such
   * an island formats a named zone split: the engine's wall time, with the engine's offset label (`GMT+7`) for the
   * zone's name. Default `false`.
   */
  readonly timeZones?: boolean;
  /**
   * The directory to resolve FormatJS from: a component's own, so the data it gets is its own install's release, which
   * its own FormatJS classes load. Each package is taken only from its nearest install from there up, never through
   * `NODE_PATH` or a global path; one that is not installed so is refused, naming it. Default: this package's own
   * install, as Node resolves it.
   */
  readonly from?: string;
}

/** A FormatJS date entry, as `locale-data/<tag>.js` adds it. */
interface DateEntry {
  readonly locale: string;
  readonly data: {
    /** The calendars it formats, preferred first. */
    readonly ca?: readonly string[];
    /** Per calendar its skeletons' patterns; from 8.x an `iso8601` table beside `gregory`. */
    readonly formats: { readonly gregory: Record<string, string>; readonly iso8601?: Record<string, string> };
    /** From 8.x: per calendar its own names, styles and intervals, `iso8601` among them. */
    readonly calendarData?: Record<string, unknown>;
    readonly intervalFormats: Record<string, unknown>;
    readonly timeZoneName?: Record<string, unknown>;
  };
}

interface KeptKeys {
  readonly skeletons: string[];
  readonly intervals: string[];
}
/**
 * Each locale's `KeptKeys` per FormatJS install, asked once per process: a build that writes again (a watch, a test)
 * reuses them. Keyed by the install's directory and the locale.
 */
const keptKeysOf = new Map<string, KeptKeys>();

/**
 * How long `kept-date-keys` may run before the build fails naming it. Every language's date data takes it about 7 s on
 * an idle machine; CI fleet slots have run this package's tests up to 10 times as long (`test/timeouts.ts`).
 */
const KEPT_DATE_KEYS_TIMEOUT_MS = 300_000;

/** How much of the end of a failed program's stderr its error carries. */
const STDERR_TAIL = 500;

/** The longest error line a failed program's error carries; past it the line is cut, ending in `…`. */
const ERROR_LINE_MAX = 500;

/**
 * A line of the kind Node prints for an uncaught error, its type and message (`RangeError: …`). Node prints it after
 * the source excerpt and before the stack, so of several the last is the uncaught error's.
 */
const ERROR_LINE = /^(?:\w*Error|\w*Exception)(?: \[[\w-]+\])?: .*$/gm;

/**
 * What a failed program printed on stderr: all of it when it is short, else its uncaught error's line, which the end
 * of a long stack leaves out, and the end.
 */
function stderrSaid(said: string): string {
  if (said.length <= STDERR_TAIL) return said;
  const tail = said.slice(-STDERR_TAIL);
  const error = said.match(ERROR_LINE)?.at(-1);
  if (error === undefined) return tail;
  const points = Array.from(error);
  const line = points.length <= ERROR_LINE_MAX ? error : `${points.slice(0, ERROR_LINE_MAX).join('')}…`;
  return `${line}; stderr ends: ${tail}`;
}

/**
 * Runs the Node program `program` with `input`, as JSON in a file whose path is its one argument, and returns what it
 * prints. Its stdin is closed: a synchronous child reading a piped stdin can block forever on macOS. The file's
 * directory is removed whether or not the program succeeds.
 *
 * @throws I18nError naming the program when it fails or runs past `timeoutMs`: with its stderr (`stderrSaid`), or its
 * exit status and signal when it printed nothing there.
 */
export function runWithInputFile(program: string, input: unknown, timeoutMs: number): string {
  const step = path.basename(program, path.extname(program));
  const dir = mkdtempSync(path.join(tmpdir(), `i18n-${step}-`));
  try {
    const file = path.join(dir, 'input.json');
    writeFileSync(file, JSON.stringify(input));
    return execFileSync(process.execPath, [program, file], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 2 ** 30,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    const { code, stderr, status, signal } = error as NodeJS.ErrnoException & { stderr?: string; status?: number | null; signal?: string | null };
    const said = String(stderr ?? error).trim();
    const how = said === '' ? `exit status ${String(status)}, signal ${String(signal)}, nothing on stderr` : stderrSaid(said);
    const why = code === 'ETIMEDOUT' ? `did not finish within ${String(timeoutMs / 1000)} s` : `failed: ${how}`;
    throw new I18nError(`${step} ${why}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Per entry, the skeletons and interval keys FormatJS reads for `KEPT_DATE_OPTIONS`, asked of `kept-date-keys` with
 * the `DateTimeFormat` `from` resolves, the release the entries were read from.
 */
function keptDateKeys(entries: readonly DateEntry[], from?: string): KeptKeys[] {
  const root = from === undefined ? undefined : path.resolve(from);
  const key = (entry: DateEntry): string => `${root ?? ''}\0${entry.locale}`;
  const asked = entries.filter((entry) => !keptKeysOf.has(key(entry)));
  if (asked.length > 0) {
    const self = fileURLToPath(import.meta.url);
    const program = path.join(path.dirname(self), `kept-date-keys${path.extname(self)}`);
    const printed = runWithInputFile(program, { entries: asked, kept: KEPT_DATE_OPTIONS, from: root }, KEPT_DATE_KEYS_TIMEOUT_MS);
    const keys = JSON.parse(printed) as KeptKeys[];
    asked.forEach((entry, index) => keptKeysOf.set(key(entry), keys[index] ?? { skeletons: [], intervals: [] }));
  }
  return entries.map((entry) => keptKeysOf.get(key(entry)) ?? { skeletons: [], intervals: [] });
}

const pick = (record: Record<string, unknown> | undefined, keep: (key: string) => boolean): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => keep(key)));

/**
 * `entry` without the ISO 8601 calendar's own patterns and data (`formats.iso8601`, `calendarData.iso8601`), which
 * FormatJS holds from 8.x, unless the language prefers that calendar: elsewhere only `calendar: 'iso8601'` reads them,
 * and without them FormatJS formats it with the Gregorian patterns, as before 8.x. Everything else is kept.
 */
function withoutIsoCalendar(entry: DateEntry): DateEntry {
  const { ca, formats, calendarData } = entry.data;
  if (ca?.[0] === 'iso8601') return entry;
  const notIso = (calendar: string): boolean => calendar !== 'iso8601';
  return {
    ...entry,
    data: {
      ...entry.data,
      formats: { ...pick(formats, notIso), gregory: formats.gregory },
      ...(calendarData === undefined ? {} : { calendarData: pick(calendarData, notIso) }),
    },
  };
}

/** `data` with each date entry {@link withoutIsoCalendar}. */
function withoutIsoCalendars(data: FormatData): FormatData {
  return data.date === undefined ? data : { ...data, date: (data.date as DateEntry[]).map(withoutIsoCalendar) };
}

/**
 * Each of `files` with its date entries kept to what `KEPT_DATE_OPTIONS` print (a Worker's add-on languages): the
 * skeletons FormatJS chooses for them, the interval formats it pairs with those and with the styles, and the zone
 * names of UTC, the only zone FormatJS formats in a Worker beside offsets, each {@link withoutIsoCalendar}.
 * Everything else is kept.
 */
function keepDates(files: readonly FormatData[], from?: string): FormatData[] {
  const entries = files.flatMap((data) => (data.date ?? []) as DateEntry[]);
  const keys = keptDateKeys(entries, from);
  const kept = new Map(
    entries.map((entry, index) => {
      const { skeletons, intervals } = keys[index] ?? { skeletons: [], intervals: [] };
      const shed = withoutIsoCalendar(entry).data;
      const { formats, intervalFormats, timeZoneName } = shed;
      const data = {
        ...shed,
        formats: { ...formats, gregory: pick(formats.gregory, (skeleton) => skeletons.includes(skeleton)) },
        intervalFormats: pick(intervalFormats, (key) => intervals.includes(key)),
        timeZoneName: pick(timeZoneName, (zone) => UTC_ALIAS.test(zone)),
      };
      return [entry, { ...entry, data }];
    }),
  );
  return files.map((data) => (data.date === undefined ? data : { ...data, date: data.date.map((entry) => kept.get(entry as DateEntry)) }));
}

/**
 * True on every release whose `writeFormatData` takes `from` (`WriteFormatDataOptions`), 3.3.0 on: a tool that passes
 * it reads this first, since a release without it would ignore `from` and write its own install's data.
 */
export const WRITE_FORMAT_DATA_TAKES_FROM = true;

/**
 * Writes the format data `tags` need in `runtime` into `outDir`, returning the paths written.
 * - `workerd`: `<tag>.json`, exactly for the tags whose `formatDataSets(tag, 'workerd')` is non-empty, which is what
 *   `catalogFor` reads (serve `outDir` at `/_i18n/intl/`). Its date data is kept to `KEPT_DATE_OPTIONS`.
 * - `browser`: `<tag>.js` for every tag, a module a page's island imports: it registers the page's sets that are off
 *   the browser allowlist, and is empty when none is. With `timeZones`, `_tz.js` too when a tag's date set is
 *   written: FormatJS's time-zone data, which each date module imports.
 *
 * @throws I18nError when a set's FormatJS package does not resolve from `from`, naming the package and the directory;
 * when FormatJS has no data file for a set, naming the language and set.
 */
export function writeFormatData(
  tags: readonly string[],
  runtime: 'workerd' | 'browser',
  outDir: string,
  options: WriteFormatDataOptions = {},
): string[] {
  mkdirSync(outDir, { recursive: true });
  const read: { tag: string; data: FormatData }[] = [];
  const resolved = new Set<FormatDataSet>();
  for (const tag of tags) {
    const sets =
      runtime === 'workerd'
        ? formatDataSets(tag, 'workerd')
        : browserFormatDataSets(tag).filter((set) => options.sets?.includes(set) ?? true);
    if (runtime === 'workerd' && sets.length === 0) continue;
    for (const set of sets.filter((needed) => !resolved.has(needed))) {
      assertResolves(set, options.from);
      resolved.add(set);
    }
    const data = readFormatData(tag, sets, options.from);
    for (const set of sets) {
      if (data[set]?.length === 0) {
        throw new I18nError(`${tag}: FormatJS has no ${set} data for "${resolveFormatLocale(tag, set)}"`);
      }
    }
    read.push({ tag, data });
  }
  if (runtime === 'workerd') {
    const kept = keepDates(read.map(({ data }) => data), options.from);
    return read.map(({ tag }, index) => {
      const file = path.join(outDir, `${tag}.json`);
      writeFileSync(file, JSON.stringify(kept[index]));
      return file;
    });
  }
  const written = read.map(({ tag, data }) => {
    const file = path.join(outDir, `${tag}.js`);
    writeFileSync(file, browserModule(tag, withoutIsoCalendars(data), options.timeZones === true));
    return file;
  });
  if (options.timeZones === true && read.some(({ data }) => data.date !== undefined)) {
    const file = path.join(outDir, `${TIME_ZONE_DATA_FILE}.js`);
    const json = JSON.stringify(readTimeZoneData('golden', options.from));
    writeFileSync(
      file,
      `// Generated by writeFormatData: FormatJS's time-zone data. Do not edit.\nimport { DateTimeFormat } from '@formatjs/intl-datetimeformat';\nDateTimeFormat.__addTZData(${json});\n`,
    );
    written.push(file);
  }
  return written;
}

let nodeClasses: Promise<FormatJsClasses> | undefined;
/** Whether Node's FormatJS `DateTimeFormat` holds the time-zone data, which is added once, with the first date set. */
let timeZoneDataAdded = false;

async function importClasses(): Promise<FormatJsClasses> {
  const entries = await Promise.all(
    FORMAT_DATA_SETS.map(async (set) => {
      const { pkg, name, named } = PACKAGES[set];
      const module = (await import(pkg)) as Record<string, unknown>;
      return [set, named ? module[name] : module['default']] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/**
 * Routes Node's formatting of `tag` through FormatJS for the sets Node lacks (`formatDataSets(tag, 'node')`), with
 * FormatJS's full time-zone data when the date set is among them, then asserts its date set prints no ICU root pattern. Call it for each language before a build formats in it.
 */
export async function loadFormatData(tag: string): Promise<void> {
  const sets = formatDataSets(tag, 'node');
  if (sets.length > 0) {
    const classes = await (nodeClasses ??= importClasses());
    if (sets.includes('date') && !timeZoneDataAdded) {
      (classes.date as unknown as { __addTZData(data: unknown): void }).__addTZData(readTimeZoneData('all'));
      timeZoneDataAdded = true;
    }
    registerFormatData(tag, readFormatData(tag, sets), classes);
  }
  assertNoRootPattern(toLocaleTag(tag));
}
