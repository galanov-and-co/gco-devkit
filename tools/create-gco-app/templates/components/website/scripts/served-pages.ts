/**
 * The pages the page checks read, in either mode.
 *
 * A static build writes every page into `dist/`, and the checks read them there. An SSR build (`output: 'server'`)
 * writes none: the built Worker renders each page on request. So in SSR mode this module starts that Worker under
 * `wrangler dev`, fetches every page of the sitemap it serves and every page the build listed in
 * `SERVER_PAGES_FILE` (each language's, the sitemap's unindexed ones included), and writes what the Worker answered
 * into {@link SERVED_PAGES_DIR}, beside a copy of the client assets. That directory has the layout a static build's
 * `dist/` has, URL path for file path, so `test:build`, `performance:page-weight` and `seo:check` read it as they
 * read `dist/`. Lighthouse and VRT load the pages from a running Worker instead (`.lighthouserc.cjs`,
 * `playwright.vrt.config.ts`).
 *
 * A page neither list holds (a route with a parameter besides `locale`) is read only when a check passes its path
 * in `extraPaths`.
 *
 * Run `pnpm build` first: this serves the build, it does not make one.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

import { COMPONENT_ROOT } from '../src/i18n/component-root.ts';
import { detectFrontendMode, type FrontendMode } from './frontend-mode.ts';
import { SERVER_PAGES_FILE } from './server-pages.ts';

/** Where an SSR run writes the served pages and the client assets. Component-relative, under the gitignored `.astro/`. */
export const SERVED_PAGES_DIR = '.astro/served-pages';

/** How long the Worker may take to answer its first request. */
const START_TIMEOUT_MS = 90_000;

/**
 * What an SSR build writes, by Astro's `outDir` (`dist/` for the only website, `dist/<name>/` for one of several):
 * the Worker config the build generates, and the client assets, laid out by URL path from the site root.
 */
export function ssrBuildPaths(componentDir: string): { config: string; assets: string } {
  const outDir = path.join(componentDir, 'dist', COMPONENT_ROOT);
  return {
    config: path.join(outDir, 'server', 'wrangler.json'),
    assets: path.join(outDir, 'client'),
  };
}

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address !== null
          ? resolve(address.port)
          : reject(new Error('no port')),
      );
    });
  });
}

/** The built Worker, served on `origin`. */
export interface BuiltWorker {
  readonly origin: string;
  /** Stops `wrangler dev` and the workerd it started. */
  stop(): Promise<void>;
}

function stopGroup(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined)
      return resolve();
    child.once('exit', () => resolve());
    // The child leads its own process group (`detached`), so this reaches the workerd wrangler started too.
    process.kill(-child.pid, 'SIGTERM');
  });
}

/**
 * The SSR build's Worker under `wrangler dev`, on a free local port, once it answers. Its generated config is
 * passed with `-c` and no `--env`: a `CLOUDFLARE_ENV` build has already flattened its environment into it.
 */
export async function startBuiltWorker(componentDir: string = process.cwd()): Promise<BuiltWorker> {
  const { config } = ssrBuildPaths(componentDir);
  if (!existsSync(config))
    throw new Error(
      `No SSR build: ${path.relative(componentDir, config)} is missing. Run \`pnpm build\` first.`,
    );
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(
    'pnpm',
    ['exec', 'wrangler', 'dev', '-c', config, '--ip', '127.0.0.1', '--port', String(port)],
    {
      cwd: componentDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    },
  );
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const worker: BuiltWorker = { origin, stop: () => stopGroup(child) };
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(
        `wrangler dev exited ${child.exitCode} before it served:\n${output.slice(-3000)}`,
      );
    try {
      await fetch(`${origin}${COMPONENT_ROOT}robots.txt`, { signal: AbortSignal.timeout(2_000) });
      return worker;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  await worker.stop();
  throw new Error(
    `wrangler dev did not answer on ${origin} within ${START_TIMEOUT_MS / 1000} s:\n${output.slice(-3000)}`,
  );
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { redirect: 'manual' });
  if (response.status !== 200) throw new Error(`${url} answered ${response.status}, not 200`);
  return response.text();
}

/** Every `<loc>` of a sitemap or sitemap index. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) =>
    match[1]!.replaceAll('&amp;', '&'),
  );
}

/**
 * The path of every page the sitemap served at `origin` lists, read from the sitemap index under the website's base
 * and each sitemap file it names. The URLs carry the production site, so only their paths are kept.
 */
export async function sitemapPaths(origin: string): Promise<string[]> {
  const index = sitemapLocs(await fetchText(`${origin}${COMPONENT_ROOT}sitemap-index.xml`));
  if (index.length === 0)
    throw new Error(`${COMPONENT_ROOT}sitemap-index.xml names no sitemap file`);
  const pages: string[] = [];
  for (const file of index)
    pages.push(
      ...sitemapLocs(await fetchText(`${origin}${new URL(file).pathname}`)).map(
        (url) => new URL(url).pathname,
      ),
    );
  if (pages.length === 0) throw new Error('the sitemap lists no page');
  return [...new Set(pages)];
}

/** Where a page served at `pagePath` is written, as a static build writes it: `/en/` is `en/index.html`. */
export function pageFile(pagePath: string): string {
  const relative = pagePath.replace(/^\//, '');
  return relative === '' || relative.endsWith('/')
    ? `${relative}index.html`
    : relative.endsWith('.html')
      ? relative
      : `${relative}/index.html`;
}

/** The path of every page the SSR build listed in `SERVER_PAGES_FILE`. */
export function recordedPaths(componentDir: string): string[] {
  const file = path.join(componentDir, SERVER_PAGES_FILE);
  if (!existsSync(file))
    throw new Error(`No page list: ${SERVER_PAGES_FILE} is missing. Run \`pnpm build\` first.`);
  return (JSON.parse(readFileSync(file, 'utf8')) as string[]).map((url) => new URL(url).pathname);
}

/** What {@link servedPages} gives the checks. */
export interface ServedPages {
  readonly mode: FrontendMode;
  /** The directory laid out as a static build's `dist/`: the page files and the client assets, by URL path. */
  readonly root: string;
  /** The URL paths of the pages read; static mode: none listed, the checks walk `root` as before. */
  readonly pages: readonly string[];
}

export interface ServedPagesOptions {
  /** The website's directory. Default: the working directory, where its scripts run. */
  readonly componentDir?: string;
  /** Pages to read besides the listed ones, by URL path (`/en/blog/first/`). SSR mode only. */
  readonly extraPaths?: readonly string[];
}

/**
 * The pages to check. Static mode: `dist/`, untouched. SSR mode: the built Worker's answer for every page of its
 * sitemap, of the build's page list and of `extraPaths`, written into {@link SERVED_PAGES_DIR} beside a copy of the client assets. A page
 * that does not answer 200 fails the run, naming it.
 */
export async function servedPages(options: ServedPagesOptions = {}): Promise<ServedPages> {
  const componentDir = path.resolve(options.componentDir ?? process.cwd());
  const mode = await detectFrontendMode(componentDir);
  if (mode === 'static') return { mode, root: path.join(componentDir, 'dist'), pages: [] };

  const root = path.join(componentDir, SERVED_PAGES_DIR);
  rmSync(root, { recursive: true, force: true });
  cpSync(ssrBuildPaths(componentDir).assets, root, { recursive: true });
  const worker = await startBuiltWorker(componentDir);
  try {
    const pages = [
      ...new Set([
        ...(await sitemapPaths(worker.origin)),
        ...recordedPaths(componentDir),
        ...(options.extraPaths ?? []),
      ]),
    ].sort();
    for (const page of pages) {
      const html = await fetchText(`${worker.origin}${page}`);
      const file = path.join(root, pageFile(page));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, html);
    }
    console.log(
      `served-pages: ${pages.length} page(s) served by the built Worker, written to ${SERVED_PAGES_DIR}/`,
    );
    return { mode, root, pages };
  } finally {
    await worker.stop();
  }
}
