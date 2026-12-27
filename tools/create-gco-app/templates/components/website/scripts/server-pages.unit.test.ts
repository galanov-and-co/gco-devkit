import type { AstroConfig, AstroIntegrationLogger } from 'astro';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SERVER_PAGES_FILE,
  serverPageUrls,
  serverRenderedPages,
  type PageRoute,
} from './server-pages.ts';

/** A route as Astro resolves it, rendered on request unless `overrides` says otherwise. */
function route(pattern: string, params: string[], overrides: Partial<PageRoute> = {}): PageRoute {
  return {
    type: 'page',
    params,
    isPrerendered: false,
    origin: 'project',
    pattern,
    generate: (data: Record<string, string | number | undefined>) =>
      pattern.replace(/\[(\w+)\]/g, (_, name: string) => String(data[name])),
    ...overrides,
  };
}

const LOCALE_HOME = route('/[locale]/', ['locale']);
const CONFIG = {
  site: 'https://example.com',
  base: '/',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
} as const;

describe('serverPageUrls', () => {
  it("lists a page whose one parameter is `locale` once per language, under the site, with the build's slash", () => {
    expect(
      serverPageUrls([LOCALE_HOME, route('/[locale]/about', ['locale'])], ['en', 'ar'], CONFIG),
    ).toEqual({
      urls: [
        'https://example.com/en/',
        'https://example.com/ar/',
        'https://example.com/en/about/',
        'https://example.com/ar/about/',
      ],
      unlisted: [],
    });
  });

  it('puts the pages under the base of one website among several', () => {
    expect(serverPageUrls([LOCALE_HOME], ['en'], { ...CONFIG, base: '/admin' }).urls).toEqual([
      'https://example.com/admin/en/',
    ]);
  });

  it.each([
    ['trailingSlash never', { ...CONFIG, trailingSlash: 'never' }],
    ['build.format file', { ...CONFIG, build: { format: 'file' } }],
  ] as const)('adds no slash with %s', (_, config) => {
    expect(serverPageUrls([route('/[locale]/about', ['locale'])], ['en'], config).urls).toEqual([
      'https://example.com/en/about',
    ]);
  });

  it('leaves out what the sitemap lists itself or never lists', () => {
    const routes = [
      route('/[locale]/', ['locale'], { isPrerendered: true }),
      route('/api/[locale]', ['locale'], { type: 'endpoint' }),
      route('/_server-islands/[name]', ['name'], { origin: 'internal' }),
      route('/404', []),
      route('/[locale]/500', ['locale']),
      route('/about', []),
    ];
    expect(serverPageUrls(routes, ['en'], CONFIG)).toEqual({ urls: [], unlisted: [] });
  });

  it('names a page with a parameter besides `locale` as unlisted', () => {
    expect(
      serverPageUrls([route('/[locale]/blog/[slug]', ['locale', 'slug'])], ['en'], CONFIG),
    ).toEqual({
      urls: [],
      unlisted: ['/[locale]/blog/[slug]'],
    });
  });

  it('lists nothing without a site to make the URLs absolute', () => {
    expect(serverPageUrls([LOCALE_HOME], ['en'], { ...CONFIG, site: undefined }).urls).toEqual([]);
  });
});

describe('serverRenderedPages', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** Runs the integration's hooks through a build of `output`, in a fresh project directory. */
  async function build(output: 'server' | 'static') {
    root = mkdtempSync(path.join(tmpdir(), 'server-pages-'));
    const { urls, integration } = serverRenderedPages(['en', 'fr'], () => ['en', 'fr', 'en-XA']);
    const hooks = integration.hooks as Record<string, (options: unknown) => unknown>;
    const config = {
      ...CONFIG,
      output,
      root: pathToFileURL(`${root}/`),
      outDir: pathToFileURL(`${root}/dist/admin/`),
    } as unknown as AstroConfig;
    const warn = vi.fn();
    const logger = { warn } as unknown as AstroIntegrationLogger;

    await hooks['astro:config:done']!({ config });
    await hooks['astro:routes:resolved']!({
      routes: [LOCALE_HOME, route('/[locale]/p/[id]', ['locale', 'id'])],
    });
    expect(urls).toEqual([]);
    await hooks['astro:build:start']!({ logger });
    const atStart = [...urls];
    await hooks['astro:build:done']!({ logger });
    return { urls, atStart, warn, list: path.join(root, 'dist', 'admin', SERVER_PAGES_FILE) };
  }

  const EXPECTED = ['https://example.com/en/', 'https://example.com/fr/'];

  it("fills the sitemap's customPages when the build starts, and warns of each unlisted route", async () => {
    const { atStart, warn } = await build('server');
    expect(atStart).toEqual(EXPECTED);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toContain('/[locale]/p/[id]');
  });

  it("writes the built languages' pages into the output directory, which a CI job that gets only dist/ reads", async () => {
    const { list } = await build('server');
    expect(JSON.parse(readFileSync(list, 'utf8'))).toEqual([
      ...EXPECTED,
      'https://example.com/en-XA/',
    ]);
  });

  it('writes no list in static output, so a static dist/ is unchanged', async () => {
    const { list } = await build('static');
    expect(existsSync(list)).toBe(false);
    expect(existsSync(path.join(root!, '.astro'))).toBe(false);
  });
});
