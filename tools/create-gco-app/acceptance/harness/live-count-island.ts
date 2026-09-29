/**
 * The live-count island fixture (phase-7-cldr-data.md step 4): an island that formats a live count at runtime,
 * on an `hy` and a `de` page, copied into a scaffolded frontend for measurement. The templates never emit it;
 * `live-count-island-fixture.unit.test.ts` lists a fresh scaffold's files to prove that.
 *
 * Its chunk graph is the page-weight report's own: the gate follows each `<astro-island>`'s import graph and
 * attributes the files to the island, and the build's hidden sourcemaps name the modules in each file.
 */
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { PACKAGE_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

export const LIVE_COUNT_FIXTURE = path.join(PACKAGE_ROOT, 'acceptance', 'fixtures', 'live-count-island');
export const LIVE_COUNT_LANGUAGES = ['hy', 'de'] as const;
export type LiveCountLanguage = (typeof LIVE_COUNT_LANGUAGES)[number];

/** Where the island's module lands in the frontend, and where its format data is written. */
export const LIVE_COUNT_MODULE = path.join('src', 'modules', 'live-count');
const FORMAT_DATA_DIR = path.join(LIVE_COUNT_MODULE, 'format-data');

/** A page's URL path, as the page-weight gate keys budgets and reports pages. */
export const liveCountPagePath = (defaultLocale: string, language: LiveCountLanguage): string =>
  `/${defaultLocale}/live-count/${language}`;

async function replaceOnce(file: string, from: string, to: string): Promise<void> {
  const source = await readFile(file, 'utf-8');
  if (source.split(from).length !== 2) throw new Error(`${file}: expected exactly one ${JSON.stringify(from)}`);
  await writeFile(file, source.replace(from, to), 'utf-8');
}

/**
 * Copies the fixture into `frontendRoot`: the module, one page per language under the default locale, a dependency
 * on the `NumberFormat` polyfill the format data registers, hidden sourcemaps (a `.map` beside each chunk, with no
 * `sourceMappingURL` comment, so the chunks' bytes are the ones a default build ships), and the `hy` page's budget.
 * Run `pnpm install` after it, then `writeLiveCountFormatData`.
 */
export async function installLiveCountIsland(frontendRoot: string, defaultLocale: string): Promise<void> {
  await cp(path.join(LIVE_COUNT_FIXTURE, 'module'), path.join(frontendRoot, LIVE_COUNT_MODULE), { recursive: true });
  const pages = path.join(frontendRoot, 'src', 'pages', defaultLocale, 'live-count');
  await mkdir(pages, { recursive: true });
  for (const language of LIVE_COUNT_LANGUAGES) {
    for (const file of [`${language}.astro`, `_${language}.meta.ts`]) {
      await cp(path.join(LIVE_COUNT_FIXTURE, 'pages', file), path.join(pages, file));
    }
  }
  const manifestPath = path.join(frontendRoot, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as { dependencies: Record<string, string> };
  manifest.dependencies['@formatjs/intl-numberformat'] = 'catalog:';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  await replaceOnce(
    path.join(frontendRoot, 'astro.config.ts'),
    "cssMinify: 'lightningcss',",
    "cssMinify: 'lightningcss',\n        sourcemap: 'hidden',",
  );
  await setLiveCountBudget(frontendRoot, defaultLocale, true);
}

/**
 * Adds (or, with `present` false, removes) the `hy` page's own `performance-budgets.json` entry. Its `script` budget,
 * 55 KB, is the page's measured JavaScript (51,703 B transfer on 2026-09-29, AI-first localization results.md, Step
 * 7.4) rounded up; `total` is the sum of the categories. The `de` page stays under the `/*` default.
 */
export async function setLiveCountBudget(frontendRoot: string, defaultLocale: string, present: boolean): Promise<void> {
  const budgetsPath = path.join(frontendRoot, 'performance-budgets.json');
  const pagePath = liveCountPagePath(defaultLocale, 'hy');
  const budgets = (JSON.parse(await readFile(budgetsPath, 'utf-8')) as { path: string }[]).filter(
    (entry) => entry.path !== pagePath,
  );
  if (present) {
    const entry = JSON.parse(await readFile(path.join(LIVE_COUNT_FIXTURE, 'hy-page-budget.json'), 'utf-8')) as object;
    budgets.push({ ...entry, path: pagePath });
  }
  await writeFile(budgetsPath, `${JSON.stringify(budgets, null, 2)}\n`, 'utf-8');
}

/** Writes each page's browser format data with the scaffold's installed `@galanov-and-co/i18n/build`. */
export async function writeLiveCountFormatData(frontendRoot: string): Promise<string> {
  const script = [
    "import { writeFormatData } from '@galanov-and-co/i18n/build';",
    `const written = writeFormatData(${JSON.stringify(LIVE_COUNT_LANGUAGES)}, 'browser', ${JSON.stringify(FORMAT_DATA_DIR)}, { sets: ['number'] });`,
    'console.log(JSON.stringify(written));',
  ].join('\n');
  const result = await runCommand('node', ['--input-type=module', '-e', script], { cwd: frontendRoot, timeout: 60_000 });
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

/** The newest page-weight report the gate wrote in `frontendRoot`. */
export async function latestPageWeightReport(frontendRoot: string): Promise<Report> {
  const dir = path.join(frontendRoot, '.performance');
  const newest = (await readdir(dir)).filter((name) => /^page-weight-.*\.json$/.test(name)).sort().at(-1);
  if (newest === undefined) throw new Error(`no page-weight report in ${dir}`);
  return JSON.parse(await readFile(path.join(dir, newest), 'utf-8')) as Report;
}

/** The single island on `pagePath`, with its modules read from each JS file's hidden sourcemap. */
export async function liveCountIslandGraph(frontendRoot: string, report: Report, pagePath: string): Promise<IslandGraph> {
  const page = report.pages.find((p) => p.pagePath === pagePath);
  if (page === undefined) throw new Error(`the page-weight report has no page ${pagePath}`);
  const [island, ...others] = page.hydration.islands;
  if (island === undefined || others.length > 0) {
    throw new Error(`${pagePath}: expected one island, found ${page.hydration.islands.length}`);
  }
  const dist = path.join(frontendRoot, 'dist');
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

/**
 * The chunk-graph test: the island holds no root-pattern module, and it bundles FormatJS exactly when its page's
 * language is off the browser allowlist for the number set (`hy`), never when it is on it (`de`). Throws naming
 * each offending module.
 */
export function assertLiveCountGraph(graph: IslandGraph, language: LiveCountLanguage): void {
  const rootPattern = modulesMatching(graph, ROOT_PATTERN_MODULE);
  if (rootPattern.length > 0) throw new Error(`${language} island holds the root-pattern assert: ${rootPattern.join(', ')}`);
  const formatJs = modulesMatching(graph, FORMATJS_MODULE);
  const data = modulesMatching(graph, new RegExp(`[/\\\\]format-data[/\\\\]${language}\\.js$`));
  if (language === 'de' && formatJs.length > 0) {
    throw new Error(`de island bundles FormatJS, though de's number set is on the browser allowlist: ${formatJs.join(', ')}`);
  }
  if (language === 'hy' && (formatJs.length === 0 || data.length === 0)) {
    throw new Error(`hy island lacks FormatJS (${formatJs.length} modules) or its number data (${data.length})`);
  }
}
