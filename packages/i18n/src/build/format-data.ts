/// <reference types="node" />
/**
 * Format data under D13's option B (phase-7-cldr-data.md "Design"): the FormatJS data a runtime lacks, written for a
 * Worker (`/_i18n/intl/<tag>.json`, read by `catalogFor`) and a browser page (a module its island imports), and
 * registered in Node, where a build formats through FormatJS for the sets Node lacks.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

import { formatDataLanguage, formatDataSets } from '../registry/format-data-sets.js';
import { resolveFormatLocale } from '../registry/format-locale.js';
import { BROWSER_ALLOWLIST, getPseudoLocale } from '../registry/languages.js';
import { FORMAT_DATA_SETS } from '../registry/sets.js';
import type { FormatDataSet } from '../registry/sets.js';
import { I18nError } from '../shared/errors.js';
import { TIME_ZONE_DATA_FILE, localeChain, registerFormatData } from '../shared/format-data.js';
import type { FormatData, FormatJsClasses } from '../shared/format-data.js';
import { toLocaleTag } from '../shared/locale.js';
import { assertNoRootPattern } from '../shared/root-pattern.js';

/**
 * Created on first use, not at import: a consumer whose tests import `./build` under Jest, as the scaffolded mobile
 * app does, sees `import.meta.url` as null, and `createRequire(null)` throws.
 */
let require: NodeJS.Require | undefined;

/** Per set: the FormatJS package, its class's name, and how its `.` export exposes the class. */
const PACKAGES: Readonly<Record<FormatDataSet, { pkg: string; name: string; named: boolean }>> = {
  number: { pkg: '@formatjs/intl-numberformat', name: 'NumberFormat', named: true },
  date: { pkg: '@formatjs/intl-datetimeformat', name: 'DateTimeFormat', named: true },
  relativeTime: { pkg: '@formatjs/intl-relativetimeformat', name: 'RelativeTimeFormat', named: false },
  list: { pkg: '@formatjs/intl-listformat', name: 'ListFormat', named: false },
};

/**
 * The payload of the first FormatJS `locale-data/<tag>.js` along `locale`'s chain (`kmr` reads `ku.js`), as the
 * arguments that file passes to `__addLocaleData`; empty when there is none, which the chain check then refuses. No entry exports it; tests read a locale's own data with it.
 */
export function readPayload(set: FormatDataSet, locale: string): unknown[] {
  const { pkg, name } = PACKAGES[set];
  const resolver = (require ??= createRequire(import.meta.url));
  for (const candidate of localeChain(locale)) {
    let file: string;
    try {
      file = resolver.resolve(`${pkg}/locale-data/${candidate}.js`);
    } catch {
      continue;
    }
    const payload: unknown[] = [];
    const Intl = { [name]: { __addLocaleData: (...data: unknown[]) => payload.push(...data) } };
    vm.runInNewContext(readFileSync(file, 'utf8'), { Intl });
    return payload;
  }
  return [];
}

/**
 * FormatJS's time-zone data: the argument `@formatjs/intl-datetimeformat/add-<set>-tz.js` passes to
 * `DateTimeFormat.__addTZData` (decisions.md PD-88). No entry exports it. `golden` ships to Workers and browsers;
 * Node, which pays no bundle or isolate memory for it, adds `all`.
 *
 * FormatJS resolves `Africa/Abidjan`'s links (`Africa/Accra`, `Atlantic/Reykjavik` and the rest) to it, and neither
 * set has an entry for it, so every one of them would be refused. It gets `Africa/Accra`'s rules, which match ICU's
 * for Abidjan from 1890 to 2037.
 */
export function readTimeZoneData(set: 'golden' | 'all' = 'golden'): unknown {
  const file = (require ??= createRequire(import.meta.url)).resolve(`@formatjs/intl-datetimeformat/add-${set}-tz.js`);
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

/** Each of `sets` for `tag`, read as its resolved format locale's FormatJS data. */
export function readFormatData(tag: string, sets: readonly FormatDataSet[]): FormatData {
  return Object.fromEntries(sets.map((set) => [set, readPayload(set, resolveFormatLocale(tag, set))]));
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
   * FormatJS, so its island formats in a named zone and the visitor's own. Without it such an island refuses every zone
   * but UTC and offsets (decisions.md PD-88). Default `false`.
   */
  readonly timeZones?: boolean;
}

/**
 * Writes the format data `tags` need in `runtime` into `outDir`, returning the paths written.
 * - `workerd`: `<tag>.json`, exactly for the tags whose `formatDataSets(tag, 'workerd')` is non-empty, which is what
 *   `catalogFor` reads (serve `outDir` at `/_i18n/intl/`).
 * - `browser`: `<tag>.js` for every tag, a module a page's island imports: it registers the page's sets that are off
 *   the browser allowlist, and is empty when none is.
 * - `_tz.json` (`workerd`), or `_tz.js` (`browser`, with `timeZones`), when a tag's date set is written: FormatJS's
 *   time-zone data, which `catalogFor` reads for a zone other than UTC, and a browser date module imports.
 *
 * @throws I18nError when FormatJS has no data file for a set, naming the language and set.
 */
export function writeFormatData(
  tags: readonly string[],
  runtime: 'workerd' | 'browser',
  outDir: string,
  options: WriteFormatDataOptions = {},
): string[] {
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  let datesThroughFormatJs = false;
  for (const tag of tags) {
    const sets =
      runtime === 'workerd'
        ? formatDataSets(tag, 'workerd')
        : browserFormatDataSets(tag).filter((set) => options.sets?.includes(set) ?? true);
    if (runtime === 'workerd' && sets.length === 0) continue;
    const data = readFormatData(tag, sets);
    for (const set of sets) {
      if (data[set]?.length === 0) {
        throw new I18nError(`${tag}: FormatJS has no ${set} data for "${resolveFormatLocale(tag, set)}"`);
      }
    }
    const file = path.join(outDir, `${tag}.${runtime === 'workerd' ? 'json' : 'js'}`);
    writeFileSync(file, runtime === 'workerd' ? JSON.stringify(data) : browserModule(tag, data, options.timeZones === true));
    written.push(file);
    if (sets.includes('date')) datesThroughFormatJs = true;
  }
  if (datesThroughFormatJs && (runtime === 'workerd' || options.timeZones === true)) {
    written.push(writeTimeZoneData(runtime, outDir));
  }
  return written;
}

/** Writes FormatJS's time-zone data for `runtime`: JSON `catalogFor` reads, or a module a date module imports. */
function writeTimeZoneData(runtime: 'workerd' | 'browser', outDir: string): string {
  const json = JSON.stringify(readTimeZoneData());
  const file = path.join(outDir, `${TIME_ZONE_DATA_FILE}.${runtime === 'workerd' ? 'json' : 'js'}`);
  writeFileSync(
    file,
    runtime === 'workerd'
      ? json
      : `// Generated by writeFormatData: FormatJS's time-zone data. Do not edit.\nimport { DateTimeFormat } from '@formatjs/intl-datetimeformat';\nDateTimeFormat.__addTZData(${json});\n`,
  );
  return file;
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
  return Object.fromEntries(entries) as FormatJsClasses;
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
