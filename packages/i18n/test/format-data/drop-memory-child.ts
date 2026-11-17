/**
 * The heap `catalogFor` holds for add-on languages before and after it drops them, as a process of its own run with
 * `--expose-gc`, so the reading is this one isolate's. Reads the built package (`dist/`), as a consumer does, and the
 * workerd format data `writeFormatData` wrote into the directory given as the first argument; a catalog is `{}`.
 *
 * Prints the heap used after a collection: once one language was loaded and dropped (the baseline: FormatJS's and
 * the package's first use), with every language loaded, and once they are dropped; and whether every language
 * formats as before when loaded again.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type * as SharedModule from '../../src/shared/index.js';
import type * as CatalogForModule from '../../src/workers/catalog-for.js';
import type * as WorkersModule from '../../src/workers/index.js';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(path.join(dist, file)).href)) as T;
const shared = await load<typeof SharedModule>('index.js');
const workers = await load<typeof CatalogForModule>(path.join('workers', 'catalog-for.js'));
const { catalogFor } = await load<typeof WorkersModule>(path.join('workers', 'index.js'));

const dir = process.argv[2] ?? '';
const codes = readdirSync(dir).map((file) => path.basename(file, '.json'));
const env = {
  ASSETS: {
    fetch: (request: Request): Promise<Response> => {
      const { pathname } = new URL(request.url);
      const file = pathname.startsWith('/_i18n/intl/') ? path.join(dir, path.basename(pathname)) : undefined;
      return Promise.resolve(new Response(file === undefined ? '{}' : readFileSync(file)));
    },
  },
};
const collect = globalThis.gc ?? (() => {
  throw new Error('run with --expose-gc');
});
const heap = (): number => {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
};

const AT = Date.UTC(2026, 0, 15, 22, 5, 9);
/** What a language prints in each set: a date in a style and in fields, a number, a relative time and a list. */
async function formatAll(code: string): Promise<string> {
  await catalogFor(env, shared.toLocaleTag(code), { mode: 'production' });
  const tag = shared.toLocaleTag(code);
  return [
    shared.formatDate(AT, tag, { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Bangkok' }),
    shared.formatDate(AT, tag, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
    shared.formatNumber(1234567.891, tag),
    shared.formatRelativeTime({ value: 3, unit: 'day' }, tag),
    shared.formatList(['A', 'B', 'C'], tag),
  ].join(' | ');
}

for (const code of codes.slice(0, 2)) await formatAll(code);
workers.resetCatalogCache();
const baseline = heap();
const printed = [];
for (const code of codes) printed.push(await formatAll(code));
const loaded = heap();
workers.resetCatalogCache();
const dropped = heap();
const again = [];
for (const code of codes) again.push(await formatAll(code));
workers.resetCatalogCache();
process.stdout.write(JSON.stringify({ languages: codes.length, baseline, loaded, dropped, same: JSON.stringify(again) === JSON.stringify(printed) }));
