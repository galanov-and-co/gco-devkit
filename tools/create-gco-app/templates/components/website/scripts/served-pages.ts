/**
 * The pages the page checks read, in either mode.
 *
 * A static build writes every page into `dist/`, and the checks read them there. An SSR build (`output: 'server'`)
 * writes none: the built Worker renders each page on request. So in SSR mode this module starts that Worker under
 * `wrangler dev`, fetches every page of the sitemap it serves and every page the build listed in its
 * `SERVER_PAGES_FILE` (each language's, the sitemap's unindexed ones included), and writes what the Worker answered
 * into {@link SERVED_PAGES_DIR}, beside a copy of the client assets. That directory has the layout a static build's
 * `dist/` has, URL path for file path, so `test:build`, `performance:page-weight` and `seo:check` read it as they
 * read `dist/`. Lighthouse and VRT load the pages from a running Worker instead (`.lighthouserc.cjs`,
 * `playwright.vrt.config.ts`).
 *
 * A route with a parameter besides `locale` is in neither list, so no check reads its pages.
 *
 * A run that renders writes {@link SERVED_PAGES_KEY} last: the build it served ({@link buildKey}) and its page
 * count. A later run on the same build reads the pages already there and starts no Worker; CI's Build Website job
 * uploads them for the page checks of the same run (`gco-website-ci.yml`). Pages rendered from another build are
 * deleted and rendered again, so a check never reads a stale page.
 *
 * Each rendering run starts its own Worker and rewrites {@link SERVED_PAGES_DIR}, so two checks run at once in one
 * website delete each other's pages: run them one after another. Run `pnpm build` first: this serves the build, it
 * does not make one.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

import { COMPONENT_ROOT } from '../src/i18n/component-root.ts';
import { detectFrontendMode } from './frontend-mode.ts';
import { SERVER_PAGES_FILE } from './server-pages.ts';

/** Where an SSR run writes the served pages and the client assets. Component-relative, under the gitignored `.astro/`. */
export const SERVED_PAGES_DIR = '.astro/served-pages';

/** What the pages in {@link SERVED_PAGES_DIR} were rendered from ({@link Rendered}). Component-relative. */
export const SERVED_PAGES_KEY = '.astro/served-pages.key.json';

/** The build a run rendered from ({@link buildKey}) and how many pages it wrote. */
export interface Rendered {
  readonly build: string;
  readonly pages: number;
}

/** What `keyFile` records, or nothing when it is missing or unreadable. */
function renderedFrom(keyFile: string): Rendered | undefined {
  try {
    return JSON.parse(readFileSync(keyFile, 'utf8')) as Rendered;
  } catch {
    return undefined;
  }
}

/** How long the Worker may take to answer its first request. */
const START_TIMEOUT_MS = 90_000;

/**
 * What an SSR build writes, by Astro's `outDir` (`dist/` for the only website, `dist/<name>/` for one of several):
 * the Worker config the build generates, the client assets, laid out by URL path from the site root, and the page
 * list (`./server-pages.ts`).
 */
export function ssrBuildPaths(componentDir: string): {
  config: string;
  assets: string;
  pages: string;
} {
  const outDir = path.join(componentDir, 'dist', COMPONENT_ROOT);
  return {
    config: path.join(outDir, 'server', 'wrangler.json'),
    assets: path.join(outDir, 'client'),
    pages: path.join(outDir, SERVER_PAGES_FILE),
  };
}

/**
 * The identity of the build in Astro's `outDir`: a SHA-256 over the path and bytes of every file in it. Two builds
 * with the same key serve the same pages. The state `wrangler dev` keeps beside the config (`.wrangler/`) is not part
 * of the build.
 */
export function buildKey(componentDir: string): string {
  const outDir = path.join(componentDir, 'dist', COMPONENT_ROOT);
  const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(outDir, path.join(entry.parentPath, entry.name)))
    .filter((file) => !file.split(path.sep).includes('.wrangler'))
    .sort();
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file}\0`).update(readFileSync(path.join(outDir, file)));
  return hash.digest('hex');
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

/** The path of every page the SSR build listed in its `SERVER_PAGES_FILE`. */
export function recordedPaths(componentDir: string): string[] {
  const file = ssrBuildPaths(componentDir).pages;
  if (!existsSync(file))
    throw new Error(
      `No page list: ${path.relative(componentDir, file)} is missing. Run \`pnpm build\` first.`,
    );
  return (JSON.parse(readFileSync(file, 'utf8')) as string[]).map((url) => new URL(url).pathname);
}

/**
 * Fetches each of `pagePaths` from `origin` and writes it under `root` where a static build would ({@link pageFile}).
 * A page that does not answer 200 rejects, naming its URL and status.
 */
export async function fetchPages(
  origin: string,
  pagePaths: readonly string[],
  root: string,
): Promise<void> {
  for (const page of pagePaths) {
    const html = await fetchText(`${origin}${page}`);
    const file = path.join(root, pageFile(page));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
}

/**
 * The directory the checks read, laid out as a static build's `dist/`. Static mode: `dist/`, untouched. SSR mode:
 * {@link SERVED_PAGES_DIR}, holding the built Worker's answer for every page of its sitemap and of the build's page
 * list beside a copy of the client assets. A page that does not answer 200 fails the run, naming it.
 *
 * `componentDir` is the website's directory; by default the working directory, where its scripts run.
 */
export async function servedPages(componentDir: string = process.cwd()): Promise<string> {
  const dir = path.resolve(componentDir);
  if ((await detectFrontendMode(dir)) === 'static') return path.join(dir, 'dist');

  const root = path.join(dir, SERVED_PAGES_DIR);
  const keyFile = path.join(dir, SERVED_PAGES_KEY);
  const key = buildKey(dir);
  const earlier = renderedFrom(keyFile);
  const rendered = earlier?.build === key;
  if (!rendered) {
    rmSync(keyFile, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
  cpSync(ssrBuildPaths(dir).assets, root, { recursive: true });
  if (rendered) {
    console.log(
      `served-pages: ${earlier.pages} page(s) rendered from this build earlier, read from ${SERVED_PAGES_DIR}/`,
    );
    return root;
  }
  const worker = await startBuiltWorker(dir);
  try {
    const pages = [
      ...new Set([...(await sitemapPaths(worker.origin)), ...recordedPaths(dir)]),
    ].sort();
    await fetchPages(worker.origin, pages, root);
    writeFileSync(keyFile, JSON.stringify({ build: key, pages: pages.length } satisfies Rendered));
    console.log(
      `served-pages: ${pages.length} page(s) served by the built Worker, written to ${SERVED_PAGES_DIR}/`,
    );
    return root;
  } finally {
    await worker.stop();
  }
}
