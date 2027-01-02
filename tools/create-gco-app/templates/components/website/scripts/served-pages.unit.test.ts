import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BUILD_OUTPUT } from '../src/config/build-output.ts';
import { COMPONENT_ROOT } from '../src/i18n/component-root.ts';
import { FRONTEND_MODE_FILE } from './frontend-mode.ts';
import {
  buildKey,
  fetchPages,
  pageFile,
  recordedPaths,
  SERVED_PAGES_DIR,
  SERVED_PAGES_KEY,
  servedPages,
  sitemapLocs,
  ssrBuildPaths,
  startBuiltWorker,
} from './served-pages.ts';
import { SERVER_PAGES_FILE } from './server-pages.ts';

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A website directory holding `files`, by component-relative path. */
function website(files: Record<string, string>): string {
  dir = mkdtempSync(path.join(tmpdir(), 'served-pages-'));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

/** The Worker's assets in the Build Output an SSR build writes. */
const ASSETS = path.join('.cloudflare', 'output', 'v1', 'workers', 'default', 'assets');

describe('sitemapLocs', () => {
  it('reads every <loc> of a sitemap index or a sitemap, unescaping &amp;', () => {
    const xml =
      '<?xml version="1.0"?><urlset><url><loc>https://example.com/en/</loc></url>' +
      '<url><loc>\n  https://example.com/en/?a=1&amp;b=2\n</loc></url></urlset>';
    expect(sitemapLocs(xml)).toEqual([
      'https://example.com/en/',
      'https://example.com/en/?a=1&b=2',
    ]);
  });

  it('reads none from a document without one', () => {
    expect(sitemapLocs('<urlset></urlset>')).toEqual([]);
  });
});

describe('pageFile', () => {
  it.each([
    ['/', 'index.html'],
    ['/en/', 'en/index.html'],
    ['/admin/en/about/', 'admin/en/about/index.html'],
    ['/en/about', 'en/about/index.html'],
    ['/en/page.html', 'en/page.html'],
  ])('writes the page served at %s to %s, as a static build does', (pagePath, file) => {
    expect(pageFile(pagePath)).toBe(file);
  });
});

describe('ssrBuildPaths', () => {
  it("names the Build Output's config and assets, and the page list in Astro's outDir for this website", () => {
    expect(ssrBuildPaths('/site')).toEqual({
      config: path.join('/site', BUILD_OUTPUT, 'config.json'),
      assets: path.join('/site', ASSETS),
      pages: path.join('/site', 'dist', COMPONENT_ROOT, SERVER_PAGES_FILE),
    });
  });
});

describe('recordedPaths', () => {
  it('reads the path of each page the build listed in its output directory', () => {
    const componentDir = website({
      [path.join('dist', COMPONENT_ROOT, SERVER_PAGES_FILE)]: JSON.stringify([
        'https://example.com/en/',
        'https://example.com/admin/fr/about/',
      ]),
    });
    expect(recordedPaths(componentDir)).toEqual(['/en/', '/admin/fr/about/']);
  });

  it('refuses a missing list, naming the build', () => {
    expect(() => recordedPaths(website({}))).toThrow(
      /server-pages\.json is missing\. Run `pnpm build`/,
    );
  });
});

describe('servedPages', () => {
  it('reads dist/ in static mode, starting no Worker', async () => {
    const componentDir = website({ [FRONTEND_MODE_FILE]: "export * from './modes/static.ts';\n" });
    expect(await servedPages(componentDir)).toBe(path.join(componentDir, 'dist'));
  });

  /** An SSR website whose build holds one client asset and no Worker config, with a page served earlier. */
  function served(build: (componentDir: string) => string): string {
    const componentDir = website({
      [FRONTEND_MODE_FILE]: "export * from './modes/ssr-workers.ts';\n",
      [path.join(ASSETS, 'app.css')]: 'body{}',
      [path.join(SERVED_PAGES_DIR, 'en', 'index.html')]: '<html>en</html>',
    });
    writeFileSync(
      path.join(componentDir, SERVED_PAGES_KEY),
      JSON.stringify({ build: build(componentDir), pages: 1, files: 1 }),
    );
    return componentDir;
  }

  it('reads the pages rendered from this build, starting no Worker', async () => {
    const componentDir = served(buildKey);
    const root = path.join(componentDir, SERVED_PAGES_DIR);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await servedPages(componentDir)).toBe(root);
    expect(log).toHaveBeenCalledWith(
      `served-pages: 1 page(s) rendered from this build earlier, read from ${SERVED_PAGES_DIR}/`,
    );
    log.mockRestore();
    expect(readFileSync(path.join(root, 'en', 'index.html'), 'utf8')).toBe('<html>en</html>');
    expect(readFileSync(path.join(root, 'app.css'), 'utf8')).toBe('body{}');
  });

  it('deletes the pages rendered from another build and renders again, saying so', async () => {
    const componentDir = served(() => 'another build');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(servedPages(componentDir)).rejects.toThrow(
      /\.cloudflare\/output\/v1\/config\.json is missing/,
    );
    expect(existsSync(path.join(componentDir, SERVED_PAGES_DIR, 'en', 'index.html'))).toBe(false);
    expect(existsSync(path.join(componentDir, SERVED_PAGES_KEY))).toBe(false);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(
        /^served-pages: the pages were rendered from build another buil, not this build's /,
      ),
    );
    log.mockRestore();
  });

  it("renders again when a page of this build's run is missing", async () => {
    const componentDir = served(buildKey);
    rmSync(path.join(componentDir, SERVED_PAGES_DIR, 'en'), { recursive: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(servedPages(componentDir)).rejects.toThrow(/is missing\. Run `pnpm build`/);
    expect(log).toHaveBeenCalledWith(
      `served-pages: ${SERVED_PAGES_DIR}/ holds 0 HTML file(s), not the 1 this build's run wrote; rendering again`,
    );
    log.mockRestore();
    expect(existsSync(path.join(componentDir, SERVED_PAGES_KEY))).toBe(false);
  });
});

describe('buildKey', () => {
  it("changes with any file's path or bytes in the build", () => {
    const componentDir = website({ [path.join(ASSETS, 'a.js')]: 'a' });
    const first = buildKey(componentDir);
    expect(buildKey(componentDir)).toBe(first);
    writeFileSync(path.join(componentDir, ASSETS, 'a.js'), 'b');
    const edited = buildKey(componentDir);
    expect(edited).not.toBe(first);
    writeFileSync(path.join(componentDir, ASSETS, 'b.js'), '');
    expect(buildKey(componentDir)).not.toBe(edited);
  });

  it('tells one file from two whose path and bytes run together', () => {
    const a = path.join(ASSETS, 'a');
    const b = path.join(ASSETS, 'b');
    const two = buildKey(website({ [a]: 'X', [b]: 'Y' }));
    // One file whose bytes end in the second file's path and bytes: the same stream as the two files when the key
    // leaves out the length, or the length and the separators.
    expect(buildKey(website({ [a]: `X${b}\0Y` }))).not.toBe(two);
    expect(buildKey(website({ [a]: `X${b}Y` }))).not.toBe(two);
  });

  it('changes with the page list', () => {
    const componentDir = website({ [path.join(ASSETS, 'a.js')]: 'a' });
    const before = buildKey(componentDir);
    const pages = path.join(componentDir, 'dist', COMPONENT_ROOT, SERVER_PAGES_FILE);
    mkdirSync(path.dirname(pages), { recursive: true });
    writeFileSync(pages, '[]');
    expect(buildKey(componentDir)).not.toBe(before);
  });

  it('leaves out the local state a dev server keeps', () => {
    const componentDir = website({ [path.join(ASSETS, 'a.js')]: 'a' });
    const before = buildKey(componentDir);
    const state = path.join(componentDir, BUILD_OUTPUT, '.wrangler', 'state');
    mkdirSync(state, { recursive: true });
    writeFileSync(path.join(state, 'metadata.sqlite'), 'x');
    expect(buildKey(componentDir)).toBe(before);
  });
});

describe('fetchPages', () => {
  let server: Server;
  let origin: string;
  beforeAll(async () => {
    server = createServer((request, response) => {
      response.statusCode = request.url === '/de/' ? 500 : 200;
      response.end(`<html>${request.url ?? ''}</html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (typeof address !== 'object' || address === null) throw new Error('no port');
    origin = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('writes each page where a static build would', async () => {
    const root = website({});
    await fetchPages(origin, ['/en/', '/en/about/'], root);
    expect(readFileSync(path.join(root, 'en', 'index.html'), 'utf8')).toBe('<html>/en/</html>');
    expect(readFileSync(path.join(root, 'en', 'about', 'index.html'), 'utf8')).toBe(
      '<html>/en/about/</html>',
    );
  });

  it('rejects a page that does not answer 200, naming its URL and status', async () => {
    await expect(fetchPages(origin, ['/en/', '/de/'], website({}))).rejects.toThrow(
      `${origin}/de/ answered 500, not 200`,
    );
  });
});

describe('startBuiltWorker', () => {
  it('refuses a website with no SSR build, naming the config it looked for', async () => {
    await expect(startBuiltWorker(website({}))).rejects.toThrow(
      /\.cloudflare\/output\/v1\/config\.json is missing\. Run `pnpm build`/,
    );
  });
});
