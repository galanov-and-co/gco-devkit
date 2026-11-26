/**
 * A browser page's format data (D13, option B; phase-7-cldr-data.md step 4, Q1) in Chromium, WebKit and Gecko: each
 * page bundles `writeFormatData`'s module for its language, as a product's island does, and formats through the
 * package's `.` entry. A language and set on the browser allowlist is not bundled and formats natively; one off it
 * is bundled and formats through FormatJS, as FormatJS prints it in Node. Setup as
 * `test/registry/registry.engines.test.ts` describes.
 */

import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { readFormatData, writeFormatData } from '../../src/build/format-data.js';
import type { WriteFormatDataOptions } from '../../src/build/format-data.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import type { FormatDataSet } from '../../src/registry/sets.js';
import type { FormatData } from '../../src/shared/format-data.js';
import {
  DATE_OPTIONS,
  DAY,
  HAW_DATE,
  HE_LIST,
  HELD_ZONE,
  KMR,
  LATE,
  NUMBER,
  RELATIVE_ONE_DAY,
  RELATIVE_THREE_DAYS,
  SPLIT_ZONES,
  UNKNOWN_ZONE,
  ZONE_OPTIONS,
  zoneRefusal,
} from './cases.ts';
import { BENGALI_SCRIPT, CARRIED, HELD, MEETEI, SOUTH_AFRICAN, samples } from './formatjs-move-cases.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINES_DIR = path.join(packageRoot, 'probe-engines', 'node_modules');
const ENGINE_TIMEOUT_MS = 180_000;
const out = mkdtempSync(path.join(tmpdir(), 'i18n-browser-data-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

type Target = 'chromium' | 'webkit' | 'firefox';
interface Page {
  evaluate<R>(fn: () => R): Promise<R>;
  addScriptTag(options: { content: string }): Promise<unknown>;
}
interface Browser {
  newPage(): Promise<Page>;
  newContext(options: { timezoneId?: string }): Promise<{ newPage(): Promise<Page> }>;
  close(): Promise<void>;
}

/** Runs `script` on a fresh page in `target`, in `timezoneId` when given, and returns what it left in `globalThis.out`. */
async function runPage(target: Target, script: string, timezoneId?: string): Promise<Record<string, unknown>> {
  const playwright = (await import(pathToFileURL(path.join(ENGINES_DIR, 'playwright', 'index.mjs')).href)) as Record<
    Target,
    { launch(): Promise<Browser> }
  >;
  const browser = await playwright[target].launch();
  try {
    const page = timezoneId === undefined ? await browser.newPage() : await (await browser.newContext({ timezoneId })).newPage();
    await page.addScriptTag({ content: script });
    return await page.evaluate(() => (globalThis as unknown as { out: Record<string, unknown> }).out);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** A page script: `imports`, then `body`, bundled from the package's sources with `@galanov-and-co/i18n` as `.`. */
async function pageScript(imports: readonly string[], body: string): Promise<string> {
  const result = await build({
    stdin: {
      contents: `${imports.map((file) => `import ${JSON.stringify(file)};`).join('\n')}\n${body}`,
      resolveDir: packageRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    alias: { '@galanov-and-co/i18n': path.join(packageRoot, 'src', 'shared', 'index.ts') },
    nodePaths: [path.join(packageRoot, 'node_modules')],
    write: false,
    logLevel: 'silent',
  });
  return result.outputFiles[0]?.text ?? '';
}

/** Each language's page module, as `writeFormatData` writes it for the browser. */
function pageModules(tags: readonly string[], options?: WriteFormatDataOptions): string[] {
  return writeFormatData(tags, 'browser', mkdtempSync(path.join(out, 'page-')), options).filter(
    (file) => path.basename(file) !== '_tz.js',
  );
}

const FORMAT_ALL = `
import { formatDate, formatList, formatNumber, formatRelativeTime, getDateTimeFormat, getListFormat, getNumberFormat,
  getPluralRules, getRelativeTimeFormat, pluralRuleFor, toLocaleTag } from '@galanov-and-co/i18n';
const native = { number: Intl.NumberFormat, date: Intl.DateTimeFormat, relativeTime: Intl.RelativeTimeFormat, list: Intl.ListFormat };
globalThis.formatAll = (code) => {
  const tag = toLocaleTag(code);
  const made = { number: getNumberFormat(tag), date: getDateTimeFormat(tag, ${JSON.stringify(DATE_OPTIONS)}),
    relativeTime: getRelativeTimeFormat(tag), list: getListFormat(tag) };
  return {
    printed: {
      number: formatNumber(${NUMBER}, tag),
      date: formatDate(${DAY}, tag, ${JSON.stringify(DATE_OPTIONS)}),
      relativeTime: formatRelativeTime({ value: 3, unit: 'day' }, tag),
      list: formatList(['A', 'B', 'C'], tag),
    },
    native: Object.fromEntries(Object.entries(made).map(([set, f]) => [set, f instanceof native[set]])),
    plural: [new Intl.PluralRules(code).select(3), pluralRuleFor(code).select(3), getPluralRules(tag).select(3)],
  };
};
`;

interface Formatted {
  printed: Record<FormatDataSet, string>;
  native: Record<FormatDataSet, boolean>;
  plural: string[];
}

const CLASSES = { number: NumberFormat, date: DateTimeFormat, relativeTime: RelativeTimeFormat, list: ListFormat };
/** What FormatJS prints in Node for `code`'s `sets`, with the same data the page bundles. */
function formatJsPrints(code: string, sets: readonly FormatDataSet[]): Partial<Record<FormatDataSet, string>> {
  const data: FormatData = readFormatData(code, sets);
  const printed: Partial<Record<FormatDataSet, string>> = {};
  for (const set of sets) {
    const Class = CLASSES[set] as unknown as { __addLocaleData(...d: unknown[]): void };
    Class.__addLocaleData(...(data[set] ?? []));
    const locale = resolveFormatLocale(code, set);
    printed[set] = {
      number: () => new NumberFormat(locale).format(NUMBER),
      date: () => new DateTimeFormat(locale, DATE_OPTIONS).format(DAY),
      relativeTime: () => new RelativeTimeFormat(locale).format(3, 'day'),
      list: () => new ListFormat(locale).format(['A', 'B', 'C']),
    }[set]();
  }
  return printed;
}

describe.each(['chromium', 'webkit', 'firefox'] as const)('the browser allowlist in %s', (target) => {
  it(
    'bundles and uses hy’s four sets (Tier 1, off the allowlist), bundles none for de (Tier 0, on it), keeps gd’s plurals, and prints kmr with ku’s data',
    async () => {
      const script = await pageScript(
        pageModules(['hy', 'de', 'gd', 'kmr']),
        `${FORMAT_ALL}globalThis.out = { hy: formatAll('hy'), de: formatAll('de'), gd: formatAll('gd'), kmr: formatAll('kmr') };`,
      );
      const page = (await runPage(target, script)) as Record<'hy' | 'de' | 'gd' | 'kmr', Formatted>;
      // Output first: a set the page failed to bundle prints the engine's fallback, and this names it.
      expect(page.hy.printed).toEqual(formatJsPrints('hy', FORMAT_DATA_SETS));
      expect(page.hy.native).toEqual({ number: false, date: false, relativeTime: false, list: false });
      expect(page.de.native).toEqual({ number: true, date: true, relativeTime: true, list: true });
      expect(page.gd.native.relativeTime).toBe(false);
      expect(page.gd.printed.relativeTime).toBe(formatJsPrints('gd', ['relativeTime']).relativeTime);
      expect(page.gd.plural).toEqual(['few', 'few', 'few']);
      // WebKit keeps `kmr` uncanonicalized, so FormatJS finds its data only under `kmr` itself.
      expect(page.kmr.printed).toEqual(KMR);
    },
    ENGINE_TIMEOUT_MS,
  );
});

/** The FormatJS majors move's languages a page bundles: ss's kin, mni-Mtei and the four with carried data. */
const MOVED = ['ss', 've', 'nr', 'mni-Mtei', ...CARRIED];

describe.each(['chromium', 'webkit', 'firefox'] as const)('the FormatJS majors move in %s', (target) => {
  it(
    'prints South African numbers for ss, ve and nr, Meetei Mayek and no Bengali script for mni-Mtei, and the held output for gn, pap, ts and tpi',
    async () => {
      const script = await pageScript(
        pageModules(MOVED),
        `import * as i18n from '@galanov-and-co/i18n';\nconst samples = ${samples.toString()};\n` +
          `globalThis.out = Object.fromEntries(${JSON.stringify(MOVED)}.map((code) => [code, samples(i18n, code)]));`,
      );
      const page = (await runPage(target, script)) as Record<string, Record<string, string>>;
      const subset = (code: string, expected: Readonly<Record<string, string>>) => Object.fromEntries(Object.keys(expected).map((key) => [key, page[code]?.[key]]));
      for (const code of ['ss', 've', 'nr']) expect(subset(code, SOUTH_AFRICAN), code).toEqual(SOUTH_AFRICAN);
      expect(subset('mni-Mtei', MEETEI)).toEqual(MEETEI);
      expect(Object.values(page['mni-Mtei'] ?? {}).filter((printed) => BENGALI_SCRIPT.test(printed))).toEqual([]);
      for (const code of CARRIED) expect(subset(code, HELD[code]), code).toEqual(HELD[code]);
    },
    ENGINE_TIMEOUT_MS,
  );
});

describe('the production path in Chromium', () => {
  it(
    'prints ts’s and tg’s relative time and new’s date (ne’s pattern) from their page modules',
    async () => {
      const script = await pageScript(
        pageModules(['ts', 'tg', 'new']),
        `${FORMAT_ALL}globalThis.out = { ts: formatAll('ts'), tg: formatAll('tg'), new: formatAll('new') };`,
      );
      const page = (await runPage('chromium', script)) as Record<'ts' | 'tg' | 'new', Formatted>;
      expect(page.ts.printed.relativeTime).toBe(RELATIVE_THREE_DAYS['ts']);
      expect(page.tg.printed.relativeTime).toBe(RELATIVE_THREE_DAYS['tg']);
      expect(page.new.native.date).toBe(false);
      expect(page.new.printed.date).toBe(formatJsPrints('new', ['date']).date);
      expect(page.new.printed.date).not.toMatch(/M\d\d/);
    },
    ENGINE_TIMEOUT_MS,
  );
});

const FORCED = ['kmr', 'he', 'haw', 'ba', 'uz-Cyrl', 'new', ...Object.keys(RELATIVE_THREE_DAYS)];

describe('the forced FormatJS path in Chromium', () => {
  it(
    'prints S4’s three gaps as CLDR 48 does: kmr, the 9, the he list, haw, and the chain check',
    async () => {
      const forced = Object.fromEntries(FORCED.map((code) => [code, readFormatData(code, FORMAT_DATA_SETS)]));
      const script = await pageScript(
        [],
        `${FORMAT_ALL}
import { registerFormatData } from '@galanov-and-co/i18n';
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
const classes = { number: NumberFormat, date: DateTimeFormat, relativeTime: RelativeTimeFormat, list: ListFormat };
const forced = ${JSON.stringify(forced)};
const attempt = (f) => { try { return f(); } catch (error) { return { threw: error.message }; } };
const out = { registered: {}, relative: {} };
for (const code of Object.keys(forced)) out.registered[code] = attempt(() => (registerFormatData(code, forced[code], classes), 'ok'));
for (const code of ${JSON.stringify(Object.keys(RELATIVE_THREE_DAYS))}) {
  out.relative[code] = { three: attempt(() => formatRelativeTime({ value: 3, unit: 'day' }, toLocaleTag(code))),
    one: attempt(() => formatRelativeTime({ value: 1, unit: 'day' }, toLocaleTag(code))) };
}
out.kmr = formatAll('kmr').printed;
out.he = [formatList(['A', 'B'], toLocaleTag('he')), formatList(['A', 'B', 'C'], toLocaleTag('he')),
  formatList(['א', 'ב', 'ג'], toLocaleTag('he')), new Intl.ListFormat('he').format(['A', 'B'])];
out.haw = formatDate(${DAY}, toLocaleTag('haw'), ${JSON.stringify(DATE_OPTIONS)});
globalThis.out = out;
`,
      );
      const page = await runPage('chromium', script);
      expect(page['registered']).toEqual(Object.fromEntries(FORCED.map((code) => [code, 'ok'])));
      expect(page['relative']).toEqual(
        Object.fromEntries(
          Object.keys(RELATIVE_THREE_DAYS).map((code) => [code, { three: RELATIVE_THREE_DAYS[code], one: RELATIVE_ONE_DAY[code] }]),
        ),
      );
      expect(page['kmr']).toEqual(KMR);
      expect(page['he']).toEqual([HE_LIST.latin.two, HE_LIST.latin.three, HE_LIST.hebrew.three, HE_LIST.latin.two]);
      expect(page['haw']).toBe(HAW_DATE);
    },
    ENGINE_TIMEOUT_MS,
  );
});

/** hy's page, its date set formatting through FormatJS, in each case PD-88 names; each a string or `threw: <message>`. */
const ZONES_PAGE = `
import { formatDate, toLocaleTag } from '@galanov-and-co/i18n';
const at = (timeZone) => { try { return formatDate(${LATE}, toLocaleTag('hy'),
  timeZone === undefined ? ${JSON.stringify(ZONE_OPTIONS)} : { ...${JSON.stringify(ZONE_OPTIONS)}, timeZone });
} catch (error) { return 'threw: ' + error.name + ': ' + error.message; } };
globalThis.out = { engineZone: new Intl.DateTimeFormat().resolvedOptions().timeZone, none: at(), utc: at('UTC'),
  offset: at(${JSON.stringify(HELD_ZONE.offset)}), held: at(${JSON.stringify(HELD_ZONE.zone)}),
  split: ${JSON.stringify(SPLIT_ZONES)}.map(([zone, offset]) => [at(zone), at(offset)]), unknown: at(${JSON.stringify(UNKNOWN_ZONE)}) };
`;

describe('PD-88: time zones on the FormatJS date path in Chromium, the page in Asia/Yerevan', () => {
  it(
    'with timeZones: formats Asia/Yerevan and the page’s own zone as +04:00, splits the zones FormatJS cannot format',
    async () => {
      const script = await pageScript(pageModules(['hy'], { sets: ['date'], timeZones: true }), ZONES_PAGE);
      const page = await runPage('chromium', script, HELD_ZONE.zone);
      expect(page['engineZone']).toBe(HELD_ZONE.zone);
      expect(page['offset']).not.toMatch(/^threw/);
      expect(page['offset']).not.toBe(page['utc']);
      expect(page['held']).toBe(page['offset']);
      expect(page['none']).toBe(page['offset']);
      for (const [zone, offset] of page['split'] as [string, string][]) expect(zone).toBe(offset);
      expect(page['unknown']).toBe(`threw: I18nError: ${zoneRefusal('hy', UNKNOWN_ZONE)}`);
    },
    ENGINE_TIMEOUT_MS,
  );

  it(
    'without it: formats UTC and an offset, and Asia/Yerevan and the page’s own zone split: the engine’s wall time',
    async () => {
      const script = await pageScript(pageModules(['hy'], { sets: ['date'] }), ZONES_PAGE);
      const page = await runPage('chromium', script, HELD_ZONE.zone);
      expect(page['utc']).not.toMatch(/^threw/);
      expect(page['offset']).not.toMatch(/^threw/);
      expect(page['offset']).not.toBe(page['utc']);
      expect(page['held']).toBe(page['offset']);
      expect(page['none']).toBe(page['offset']);
    },
    ENGINE_TIMEOUT_MS,
  );
});
