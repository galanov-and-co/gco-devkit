/**
 * What the workerd tests' `ASSETS` binding serves, written by `vitest.workers.config.ts` before the pool starts: the
 * committed catalogs (`assets/_i18n/`), a catalog for every other registry language compiled from the English
 * source, and `writeFormatData`'s workerd output at `/_i18n/intl/`, as a product's `sync` and build would write them.
 * Generated, never committed: 4.5 MB of FormatJS data.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readFormatData } from '../../src/build/format-data.js';
import { compileSource, compileTranslation, writeFormatData } from '../../src/build/index.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import type { FormatData } from '../../src/shared/format-data.js';
import { RELATIVE_THREE_DAYS } from '../format-data/cases.ts';
import { nyOwnDate } from '../format-data/ny-own-date.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Served by `wrangler.jsonc`; under `node_modules/.cache`, so it is ignored with the rest of `node_modules`. */
export const ASSETS_DIR = path.join(HERE, '..', '..', 'node_modules', '.cache', 'i18n-workers-assets');

/** The languages the forced FormatJS path runs in workerd, every set as `readFormatData` reads it. */
const FORCED = [...Object.keys(RELATIVE_THREE_DAYS), 'kmr', 'he', 'haw', 'new', 'gd'];

export interface WorkerAssets {
  /** The languages `writeFormatData` wrote a workerd file for, in registry order. */
  readonly formatDataWritten: string[];
  /** Every set of each forced language's data. */
  readonly forced: Record<string, FormatData>;
  /** `ny`'s own CLDR 48 date data (not its `format_locale`'s): the month-name control's fixture (`ny-own-date.ts`). */
  readonly nyOwnDate: FormatData;
}

export function writeWorkerAssets(): WorkerAssets {
  rmSync(ASSETS_DIR, { recursive: true, force: true });
  const catalogs = path.join(ASSETS_DIR, '_i18n');
  mkdirSync(catalogs, { recursive: true });
  cpSync(path.join(HERE, 'assets', '_i18n'), catalogs, { recursive: true });
  const committed = new Set(readdirSync(catalogs));
  // `due` formats a date through the `t`'s own formatters.
  const source = compileSource({
    title: { message: 'Welcome to the library', context: 'Home page heading' },
    due: { message: 'Due {day, date, long}', context: 'A loan’s due date' },
  });
  // Every registry language, and ar-XB beside the committed en-XA.
  for (const code of [...LANGUAGES.map((l) => l.code), 'ar-XB']) {
    if (committed.has(`${code}.json`)) continue;
    const { catalog } = compileTranslation({ title: 'Welcome to the library', due: 'Due {day, date, long}' }, { locale: code, source });
    writeFileSync(path.join(catalogs, `${code}.json`), `${JSON.stringify(catalog)}\n`);
  }
  const written = writeFormatData(
    LANGUAGES.map((l) => l.code),
    'workerd',
    path.join(catalogs, 'intl'),
  );
  return {
    formatDataWritten: written.map((file) => path.basename(file, '.json')),
    forced: Object.fromEntries(FORCED.map((code) => [code, readFormatData(code, FORMAT_DATA_SETS)])),
    nyOwnDate: { date: nyOwnDate() },
  };
}
