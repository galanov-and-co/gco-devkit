import { servedPages } from '../../scripts/served-pages.ts';

/**
 * In SSR mode, writes the pages the built Worker serves where `built-pages.ts` reads them; in static mode it reads
 * `dist/` and this does nothing.
 */
export default async function setup(): Promise<void> {
  await servedPages();
}
