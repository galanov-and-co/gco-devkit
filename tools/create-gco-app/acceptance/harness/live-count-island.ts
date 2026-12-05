/**
 * The live-count island fixture (phase-7-cldr-data.md step 4): an island that formats a live count at runtime,
 * copied into a scaffolded website for measurement, on three pages. The compiled `hy` page formats the declared
 * type through step 5's compiled formatter (PD-80). The second `hy` page's island also formats an undeclared
 * percent, so FormatJS formats its number set (PD-81). The `de` page is on the browser allowlist. The templates never emit it;
 * `live-count-island-fixture.unit.test.ts` lists a fresh scaffold's files to prove that.
 *
 * Its chunk graph is the page-weight report's own: the gate follows each `<astro-island>`'s import graph and
 * attributes the files to the island, and the build's hidden sourcemaps name the modules in each file.
 */
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { LIVE_COUNT_PATTERN_TYPES } from '../fixtures/live-count-island/module/pattern-types.js';
import { PACKAGE_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

export const LIVE_COUNT_FIXTURE = path.join(PACKAGE_ROOT, 'acceptance', 'fixtures', 'live-count-island');
export const LIVE_COUNT_PAGES = ['hy', 'hy-formatjs', 'de'] as const;
export type LiveCountPage = (typeof LIVE_COUNT_PAGES)[number];
/** The page that carries its own budget entry: the FormatJS `hy` page. */
export const BUDGETED_PAGE: LiveCountPage = 'hy-formatjs';

/** Where the island's module lands in the website, and where each page's format data is written. */
export const LIVE_COUNT_MODULE = path.join('src', 'modules', 'live-count');
const FORMAT_DATA_DIR = path.join(LIVE_COUNT_MODULE, 'format-data');
const FORMATJS_DATA_DIR = path.join(LIVE_COUNT_MODULE, 'format-data-formatjs');

/** A page's URL path, as the page-weight gate keys budgets and reports pages. */
export const liveCountPagePath = (defaultLocale: string, page: LiveCountPage): string =>
  `/${defaultLocale}/live-count/${page}`;

async function replaceOnce(file: string, from: string, to: string): Promise<void> {
  const source = await readFile(file, 'utf-8');
  if (source.split(from).length !== 2) throw new Error(`${file}: expected exactly one ${JSON.stringify(from)}`);
  await writeFile(file, source.replace(from, to), 'utf-8');
}

/**
 * Copies the fixture into `websiteRoot`: the module, one page per language under the default locale, a dependency
 * on the `NumberFormat` polyfill the format data registers, hidden sourcemaps (a `.map` beside each chunk, with no
 * `sourceMappingURL` comment, so the chunks' bytes are the ones a default build ships), and the FormatJS `hy` page's
 * budget.
 * Run `pnpm install` after it, then `writeLiveCountFormatData`.
 */
export async function installLiveCountIsland(websiteRoot: string, defaultLocale: string): Promise<void> {
  await cp(path.join(LIVE_COUNT_FIXTURE, 'module'), path.join(websiteRoot, LIVE_COUNT_MODULE), { recursive: true });
  const pages = path.join(websiteRoot, 'src', 'pages', defaultLocale, 'live-count');
  await mkdir(pages, { recursive: true });
  for (const page of LIVE_COUNT_PAGES) {
    for (const file of [`${page}.astro`, `_${page}.meta.ts`]) {
      await cp(path.join(LIVE_COUNT_FIXTURE, 'pages', file), path.join(pages, file));
    }
  }
  const manifestPath = path.join(websiteRoot, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as { dependencies: Record<string, string> };
  manifest.dependencies['@formatjs/intl-numberformat'] = 'catalog:';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  await replaceOnce(
    path.join(websiteRoot, 'astro.config.ts'),
    "cssMinify: 'lightningcss',",
    "cssMinify: 'lightningcss',\n        sourcemap: 'hidden',",
  );
  await setLiveCountBudget(websiteRoot, defaultLocale, true);
}

/**
 * Adds (or, with `present` false, removes) the FormatJS `hy` page's own `performance-budgets.json` entry. Its
 * `script` budget, 72 KB, is the FormatJS page's measured JavaScript with the entry's first headroom (60 KB over
 * 56,594 B): the island's 64,875 B plus the site's language-picker module's 2,417 B, 67,292 B transfer, measured
 * in CI on 2026-12-05 with intl-numberformat 10.1.2; `total` is the sum of the categories. The compiled `hy` page
 * and the `de` page stay under the `/*` default.
 */
export async function setLiveCountBudget(websiteRoot: string, defaultLocale: string, present: boolean): Promise<void> {
  const budgetsPath = path.join(websiteRoot, 'performance-budgets.json');
  const pagePath = liveCountPagePath(defaultLocale, BUDGETED_PAGE);
  const budgets = (JSON.parse(await readFile(budgetsPath, 'utf-8')) as { path: string }[]).filter(
    (entry) => entry.path !== pagePath,
  );
  if (present) {
    const entry = JSON.parse(await readFile(path.join(LIVE_COUNT_FIXTURE, 'hy-formatjs-page-budget.json'), 'utf-8')) as object;
    budgets.push({ ...entry, path: pagePath });
  }
  await writeFile(budgetsPath, `${JSON.stringify(budgets, null, 2)}\n`, 'utf-8');
}

/**
 * Writes each page's browser format data with the scaffold's installed `@galanov-and-co/i18n/build`: the compiled
 * `hy` page's compiled formatter for the declared list, and FormatJS number data for `de` (none: it is on the
 * allowlist) and for the second `hy` page.
 */
export async function writeLiveCountFormatData(websiteRoot: string): Promise<string> {
  const script = [
    "import { writeCompiledNumber, writeFormatData } from '@galanov-and-co/i18n/build';",
    'const written = [',
    `  ...writeCompiledNumber(['hy'], ${JSON.stringify(LIVE_COUNT_PATTERN_TYPES)}, ${JSON.stringify(FORMAT_DATA_DIR)}),`,
    `  ...writeFormatData(['de'], 'browser', ${JSON.stringify(FORMAT_DATA_DIR)}, { sets: ['number'] }),`,
    `  ...writeFormatData(['hy'], 'browser', ${JSON.stringify(FORMATJS_DATA_DIR)}, { sets: ['number'] }),`,
    '];',
    'console.log(JSON.stringify(written));',
  ].join('\n');
  const result = await runCommand('node', ['--input-type=module', '-e', script], { cwd: websiteRoot, timeout: 60_000 });
  if (result.exitCode !== 0) throw new Error(`writeFormatData failed:\n${result.output.slice(-3000)}`);
  return result.stdout;
}

/** One island on a page, as the page-weight report attributes it, with the modules its files were built from. */
export interface IslandGraph {
  readonly entries: readonly string[];
  readonly files: readonly string[];
  readonly transferSize: number;
  /** The page's whole `javascript` category, transfer bytes: what its `script` budget gates. */
  readonly pageScriptTransferSize: number;
  /** Each module in the island's files, from their sourcemaps: absolute, symlinks as the bundler saw them. */
  readonly modules: readonly string[];
}

interface Report {
  pages: {
    pagePath: string;
    assets: { external: Record<string, { transferSize: number } | undefined> };
    hydration: { islands: { entries: string[]; transferSize: number; files: { file: string }[] }[] };
  }[];
}

/** The newest page-weight report the gate wrote in `websiteRoot`. */
export async function latestPageWeightReport(websiteRoot: string): Promise<Report> {
  const dir = path.join(websiteRoot, '.performance');
  const newest = (await readdir(dir)).filter((name) => /^page-weight-.*\.json$/.test(name)).sort().at(-1);
  if (newest === undefined) throw new Error(`no page-weight report in ${dir}`);
  return JSON.parse(await readFile(path.join(dir, newest), 'utf-8')) as Report;
}

/** The single island on `pagePath`, with its modules read from each JS file's hidden sourcemap. */
export async function liveCountIslandGraph(websiteRoot: string, report: Report, pagePath: string): Promise<IslandGraph> {
  const page = report.pages.find((p) => p.pagePath === pagePath);
  if (page === undefined) throw new Error(`the page-weight report has no page ${pagePath}`);
  const [island, ...others] = page.hydration.islands;
  if (island === undefined || others.length > 0) {
    throw new Error(`${pagePath}: expected one island, found ${page.hydration.islands.length}`);
  }
  const dist = path.join(websiteRoot, 'dist');
  const modules: string[] = [];
  for (const { file } of island.files.filter((f) => f.file.endsWith('.js'))) {
    const mapPath = path.join(dist, `${file}.map`);
    const map = JSON.parse(await readFile(mapPath, 'utf-8')) as { sources: string[]; sourceRoot?: string };
    modules.push(...map.sources.map((source) => path.resolve(path.dirname(mapPath), map.sourceRoot ?? '', source)));
  }
  return {
    entries: island.entries,
    files: island.files.map((f) => f.file),
    transferSize: island.transferSize,
    pageScriptTransferSize: page.assets.external['javascript']?.transferSize ?? 0,
    modules,
  };
}

/** The modules in `graph` whose path matches `pattern`. */
export const modulesMatching = (graph: IslandGraph, pattern: RegExp): string[] =>
  graph.modules.filter((module) => pattern.test(module));

/** The shared root-pattern assert: Workers and Node only, never in a browser island (Design, root-pattern assert). */
export const ROOT_PATTERN_MODULE = /[/\\]root-pattern\.[jt]s$/;
/** Any FormatJS module: a polyfill class or its data. */
export const FORMATJS_MODULE = /[/\\]@formatjs[/\\]/;

/** A page's data module: the compiled one in `format-data/`, FormatJS's in `format-data-formatjs/`. */
const dataModule = (dir: string, language: string): RegExp => new RegExp(`[/\\\\]${dir}[/\\\\]${language}\\.js$`);

/**
 * The chunk-graph test: no island holds the root-pattern module. The compiled `hy` page holds its compiled number
 * module and no FormatJS module; the FormatJS `hy` page holds `hy`'s FormatJS number data and the polyfill; the `de`
 * page, on the browser allowlist for the number set, holds no FormatJS module. Throws naming each offending module.
 */
export function assertLiveCountGraph(graph: IslandGraph, page: LiveCountPage): void {
  const rootPattern = modulesMatching(graph, ROOT_PATTERN_MODULE);
  if (rootPattern.length > 0) throw new Error(`${page} island holds the root-pattern assert: ${rootPattern.join(', ')}`);
  const formatJs = modulesMatching(graph, FORMATJS_MODULE);
  if (page === 'de' && formatJs.length > 0) {
    throw new Error(`de island bundles FormatJS, though de's number set is on the browser allowlist: ${formatJs.join(', ')}`);
  }
  if (page === 'hy') {
    const compiled = modulesMatching(graph, dataModule('format-data', 'hy'));
    if (formatJs.length > 0 || compiled.length === 0) {
      throw new Error(`the compiled hy island holds FormatJS (${formatJs.join(', ') || 'none'}) or lacks its compiled module (${compiled.length})`);
    }
  }
  if (page === 'hy-formatjs') {
    const data = modulesMatching(graph, dataModule('format-data-formatjs', 'hy'));
    const polyfill = modulesMatching(graph, /[/\\]@formatjs[/\\]intl-numberformat[/\\]/);
    if (polyfill.length === 0 || data.length === 0) {
      throw new Error(`the FormatJS hy island lacks the NumberFormat polyfill (${polyfill.length} modules) or its number data (${data.length})`);
    }
  }
}
