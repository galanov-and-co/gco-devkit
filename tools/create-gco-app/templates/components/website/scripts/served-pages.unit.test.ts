import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { COMPONENT_ROOT } from '../src/i18n/component-root.ts';
import { FRONTEND_MODE_FILE } from './frontend-mode.ts';
import {
  fetchPages,
  pageFile,
  recordedPaths,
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
  it("names the Worker config and the client assets in Astro's outDir for this website", () => {
    expect(ssrBuildPaths('/site')).toEqual({
      config: path.join('/site', 'dist', COMPONENT_ROOT, 'server', 'wrangler.json'),
      assets: path.join('/site', 'dist', COMPONENT_ROOT, 'client'),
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
      /server\/wrangler\.json is missing\. Run `pnpm build`/,
    );
  });
});
