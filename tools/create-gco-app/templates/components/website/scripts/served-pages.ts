/**
 * The pages the page checks read, in either mode.
 *
 * A static build writes every page into `dist/`, and the checks read them there. An SSR build (`output: 'server'`)
 * writes none: the built Worker renders each page on request. So in SSR mode this module starts that Worker under
 * `astro preview`, fetches every page of the sitemap it serves and every page the build listed in its
 * `SERVER_PAGES_FILE` (each language's, the sitemap's unindexed ones included), and writes what the Worker answered
 * into {@link SERVED_PAGES_DIR}, beside a copy of the client assets. That directory has the layout a static build's
 * `dist/` has, URL path for file path, so `test:build`, `performance:page-weight` and `seo:check` read it as they
 * read `dist/`. Lighthouse (`.lighthouserc.cjs`) and the checks in `visual/` load the pages from a running Worker
 * instead.
 *
 * A route with a parameter besides `locale` is in neither list, so no check reads its pages.
 *
 * A run that renders writes {@link SERVED_PAGES_KEY} last: the build it served ({@link buildKey}) and how many pages
 * and HTML files it wrote. A later run on the same build, with every HTML file still there, reads them and starts no
 * Worker; CI's Build Website job uploads them for the page checks of the same run (`gco-website-ci.yml`). Pages
 * rendered from another build, or a directory missing some, are deleted and rendered again. The key covers the build
 * only, not the local bindings' data or anything else the Worker reads at run time: to render again after changing
 * those, delete {@link SERVED_PAGES_KEY}.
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

import { BUILD_OUTPUT, SSR_ASSETS } from '../src/config/build-output.ts';
import { COMPONENT_ROOT } from '../src/i18n/component-root.ts';
import { detectFrontendMode } from './frontend-mode.ts';
import { SERVER_PAGES_FILE } from './server-pages.ts';

/** Where an SSR run writes the served pages and the client assets. Component-relative, under the gitignored `.astro/`. */
export const SERVED_PAGES_DIR = '.astro/served-pages';

/** What the pages in {@link SERVED_PAGES_DIR} were rendered from ({@link Rendered}). Component-relative. */
export const SERVED_PAGES_KEY = '.astro/served-pages.key.json';

/** The build a run rendered from ({@link buildKey}), how many pages it fetched and how many HTML files it left. */
export interface Rendered {
  readonly build: string;
  readonly pages: number;
  readonly files: number;
}

/** What `keyFile` records, or nothing when it is missing, unreadable or of another shape. */
function renderedFrom(keyFile: string): Rendered | undefined {
  try {
    const read = JSON.parse(readFileSync(keyFile, 'utf8')) as Partial<Rendered>;
    return typeof read.build === 'string' &&
      typeof read.pages === 'number' &&
      typeof read.files === 'number'
      ? (read as Rendered)
      : undefined;
  } catch {
    return undefined;
  }
}

/** How many HTML files are under `root`. */
function htmlFiles(root: string): number {
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith('.html'),
  ).length;
}

/** How long the Worker may take to answer its first request. */
const START_TIMEOUT_MS = 90_000;

/**
 * What an SSR build writes. The Cloudflare Vite plugin writes the Build Output (`.cloudflare/output/v1/`): its
 * `config.json`, and the Worker's assets, laid out by URL path from the site root. Astro's `outDir` (`dist/` for the
 * only website, `dist/<name>/` for one of several) keeps the page list (`./server-pages.ts`).
 */
export function ssrBuildPaths(componentDir: string): {
  config: string;
  assets: string;
  pages: string;
} {
  const output = path.join(componentDir, BUILD_OUTPUT);
  return {
    config: path.join(output, 'config.json'),
    assets: path.join(componentDir, SSR_ASSETS),
    pages: path.join(componentDir, 'dist', COMPONENT_ROOT, SERVER_PAGES_FILE),
  };
}

/**
 * The identity of the SSR build: a SHA-256 over the path, length and bytes of every file in its Build Output, and of
 * its page list. Two builds with the same key are the same build. Local state a dev server keeps (`.wrangler/`) is not
 * part of the build.
 */
export function buildKey(componentDir: string): string {
  const files = readdirSync(path.join(componentDir, BUILD_OUTPUT), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(componentDir, path.join(entry.parentPath, entry.name)))
    .filter((file) => !file.split(path.sep).includes('.wrangler'));
  const pages = ssrBuildPaths(componentDir).pages;
  if (existsSync(pages)) files.push(path.relative(componentDir, pages));
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    const bytes = readFileSync(path.join(componentDir, file));
    hash.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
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
  /** Stops `astro preview` and the workerd it started. */
  stop(): Promise<void>;
}

function stopGroup(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined)
      return resolve();
    child.once('exit', () => resolve());
    // The child leads its own process group (`detached`), so this reaches the workerd the preview started too.
    process.kill(-child.pid, 'SIGTERM');
  });
}

/**
 * The SSR build's Worker under `astro preview`, on a free local port, once it answers. The preview serves the Build
 * Output as built, in the mode it was built in: the plain `pnpm build` builds `development`.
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
    // `--ignore-lock`: under a detected agent, Astro backgrounds the preview and the foreground exits 0, leaving a
    // server this process group cannot stop.
    ['exec', 'astro', 'preview', '--ignore-lock', '--host', '127.0.0.1', '--port', String(port)],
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
        `astro preview exited ${child.exitCode} before it served:\n${output.slice(-3000)}`,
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
    `astro preview did not answer on ${origin} within ${START_TIMEOUT_MS / 1000} s:\n${output.slice(-3000)}`,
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
  if (earlier?.build === key) {
    cpSync(ssrBuildPaths(dir).assets, root, { recursive: true });
    const files = htmlFiles(root);
    if (files === earlier.files) {
      console.log(
        `served-pages: ${earlier.pages} page(s) rendered from this build earlier, read from ${SERVED_PAGES_DIR}/`,
      );
      return root;
    }
    console.log(
      `served-pages: ${SERVED_PAGES_DIR}/ holds ${files} HTML file(s), not the ${earlier.files} this build's run ` +
        'wrote; rendering again',
    );
  } else if (earlier !== undefined)
    console.log(
      `served-pages: the pages were rendered from build ${earlier.build.slice(0, 12)}, not this build's ` +
        `${key.slice(0, 12)}; rendering again`,
    );
  rmSync(keyFile, { force: true });
  rmSync(root, { recursive: true, force: true });
  cpSync(ssrBuildPaths(dir).assets, root, { recursive: true });
  const worker = await startBuiltWorker(dir);
  try {
    const pages = [
      ...new Set([...(await sitemapPaths(worker.origin)), ...recordedPaths(dir)]),
    ].sort();
    await fetchPages(worker.origin, pages, root);
    writeFileSync(
      keyFile,
      JSON.stringify({
        build: key,
        pages: pages.length,
        files: htmlFiles(root),
      } satisfies Rendered),
    );
    console.log(
      `served-pages: ${pages.length} page(s) served by the built Worker, written to ${SERVED_PAGES_DIR}/`,
    );
    return root;
  } finally {
    await worker.stop();
  }
}
