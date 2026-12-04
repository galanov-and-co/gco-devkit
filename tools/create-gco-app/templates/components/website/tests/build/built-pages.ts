import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { FRONTEND_MODE_FILE, parseFrontendMode } from '../../scripts/frontend-mode.ts';
import { SERVED_PAGES_DIR } from '../../scripts/served-pages.ts';
import { COMPONENT_ROOT } from '../../src/i18n/component-root.ts';
import { LOCALES, USER_FACING_LOCALES } from '../../src/i18n/locales.ts';

const COMPONENT_DIR = path.resolve(import.meta.dirname, '../..');
/** Whether the website is in SSR mode (`pnpm mode:ssr`). */
export const SSR =
  parseFrontendMode(readFileSync(path.join(COMPONENT_DIR, FRONTEND_MODE_FILE), 'utf8')) === 'ssr';

/**
 * The languages this mode has pages in, as `SERVED_LOCALES` in `src/i18n/server-t/` names them: every language in
 * static mode, the user-facing ones in SSR mode. That module is not imported: in SSR mode it reads
 * `cloudflare:workers`, which only workerd resolves.
 */
export const PAGE_LOCALES: readonly string[] = SSR ? USER_FACING_LOCALES : LOCALES;

/**
 * The pages, under this website's root. Static mode: Astro's `outDir`, which is `dist/` for the only website and
 * `dist/<name>/` for one of several (`astro.config.ts`), so it is `dist` joined with the component root. SSR mode
 * writes no page there: `vitest.build.config.ts` has `scripts/served-pages.ts` write the pages the built Worker
 * serves into `SERVED_PAGES_DIR` first, laid out the same way.
 */
const PAGES = path.join(COMPONENT_DIR, SSR ? SERVED_PAGES_DIR : 'dist', COMPONENT_ROOT);
export const DIST = (() => {
  try {
    return readdirSync(PAGES).length > 0 ? PAGES : undefined;
  } catch {
    return undefined;
  }
})();

/** Every built HTML page, as paths relative to `DIST`. */
export function builtPages(): string[] {
  if (DIST === undefined) throw new Error('No build output: run `pnpm build` first.');
  return readdirSync(DIST, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => path.relative(DIST, path.join(entry.parentPath, entry.name)));
}

const parsed = new Map<string, Document>();

/**
 * The parsed document of a built page, parsed once per test file: several tests walk every page, and parsing each
 * page again per test outran the default test timeout with two websites' pages on a loaded host.
 */
export function builtPage(page: string): Document {
  if (DIST === undefined) throw new Error('No build output: run `pnpm build` first.');
  const cached = parsed.get(page);
  if (cached !== undefined) return cached;
  const document = new JSDOM(readFileSync(path.join(DIST, page), 'utf8')).window.document;
  parsed.set(page, document);
  return document;
}
