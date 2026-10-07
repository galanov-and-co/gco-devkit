/**
 * The package's formatting of `ny`, a language Node does not claim, as a process of its own, so a test can run
 * it under another default locale (`LC_ALL`), which ICU reads once at startup. Reads the built package (`dist/`),
 * as a consumer does.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(path.join(dist, file)).href)) as T;
const shared = await load<typeof import('../../src/shared/index.js')>('index.js');
const build = await load<typeof import('../../src/build/index.js')>(path.join('build', 'index.js'));

const ny = shared.toLocaleTag('ny');
await build.loadFormatData('ny');
const WORDS = ['dzina', 'chakudya', 'hatchi', 'cz', 'iwe', 'item 10', 'item 9'];
process.stdout.write(
  JSON.stringify({
    defaultLocale: new Intl.DateTimeFormat().resolvedOptions().locale,
    native: new Intl.NumberFormat('ny').format(1234567.891),
    number: shared.formatNumber(1234567.891, ny),
    sorted: [...WORDS].sort(shared.createComparator(ny, { numeric: true })),
    collator: shared.getCollator(ny, { numeric: true }).resolvedOptions().locale,
  }),
);
