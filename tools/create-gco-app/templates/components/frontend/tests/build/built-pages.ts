import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** The static output: `dist/` in static mode, `dist/client/` under the Cloudflare adapter. */
export const DIST = ['dist/client', 'dist']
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

/** The parsed document of a built page. */
export function builtPage(page: string): Document {
  if (DIST === undefined) throw new Error('No build output: run `pnpm build` first.');
  return new JSDOM(readFileSync(path.join(DIST, page), 'utf8')).window.document;
}
