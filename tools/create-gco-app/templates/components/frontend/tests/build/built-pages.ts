import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { COMPONENT_ROOT } from '../../src/i18n/component-root.ts';

/**
 * The static output. Astro's `outDir` is `dist/` for the only frontend and `dist/<name>/` for one of several
 * (`astro.config.ts`), so it is `dist` joined with the component root; the Cloudflare adapter puts the pages in
 * its `client/`.
 */
const OUT_DIR = path.join('dist', COMPONENT_ROOT);
export const DIST = [path.join(OUT_DIR, 'client'), OUT_DIR]
  .map((dir) => path.resolve(import.meta.dirname, '../..', dir))
  .find((dir) => {
    try {
      return readdirSync(dir).length > 0;
    } catch {
      return false;
    }
  });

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
 * page again per test outran the default test timeout with two frontends' pages on a loaded host.
 */
export function builtPage(page: string): Document {
  if (DIST === undefined) throw new Error('No build output: run `pnpm build` first.');
  const cached = parsed.get(page);
  if (cached !== undefined) return cached;
  const document = new JSDOM(readFileSync(path.join(DIST, page), 'utf8')).window.document;
  parsed.set(page, document);
  return document;
}
