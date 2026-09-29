/**
 * What the workerd tests' `ASSETS` binding serves, written by `vitest.workers.config.ts` before the pool starts: the
 * committed catalogs (`assets/_i18n/`), a catalog for every other registry language compiled from the English
 * source, and `writeFormatData`'s workerd output at `/_i18n/intl/`, as a product's `sync` and build would write them.
 * Generated, never committed: 16 MB of FormatJS data.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compileSource, compileTranslation, writeFormatData } from '../../src/build/index.js';
import { readFormatData, readPayload } from '../../src/build/format-data.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import { TIME_ZONE_DATA_FILE } from '../../src/shared/format-data.js';
import type { FormatData } from '../../src/shared/format-data.js';
import { RELATIVE_THREE_DAYS } from '../format-data/cases.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Served by `wrangler.jsonc`; under `node_modules/.cache`, so it is ignored with the rest of `node_modules`. */
export const ASSETS_DIR = path.join(HERE, '..', '..', 'node_modules', '.cache', 'i18n-workers-assets');

/** The languages the forced FormatJS path runs in workerd, every set as `readFormatData` reads it. */
const FORCED = [...Object.keys(RELATIVE_THREE_DAYS), 'kmr', 'he', 'haw', 'new', 'ceb'];

export interface WorkerAssets {
  /** The languages `writeFormatData` wrote a workerd file for, in registry order; its time-zone data is not one. */
  readonly formatDataWritten: string[];
  /** Every set of each forced language's data. */
  readonly forced: Record<string, FormatData>;
  /** `ny`'s own CLDR date data (not its `format_locale`'s): the month-name control's fixture. */
  readonly nyOwnDate: FormatData;
}

export function writeWorkerAssets(): WorkerAssets {
  rmSync(ASSETS_DIR, { recursive: true, force: true });
  const catalogs = path.join(ASSETS_DIR, '_i18n');
  mkdirSync(catalogs, { recursive: true });
  cpSync(path.join(HERE, 'assets', '_i18n'), catalogs, { recursive: true });
  const committed = new Set(readdirSync(catalogs));
  const source = compileSource({ title: { message: 'Welcome to the library', context: 'Home page heading' } });
  // Every registry language, and ar-XB beside the committed en-XA.
  for (const code of [...LANGUAGES.map((l) => l.code), 'ar-XB']) {
    if (committed.has(`${code}.json`)) continue;
    const { catalog } = compileTranslation({ title: 'Welcome to the library' }, { locale: code, source });
    writeFileSync(path.join(catalogs, `${code}.json`), `${JSON.stringify(catalog)}\n`);
  }
  const written = writeFormatData(
    LANGUAGES.map((l) => l.code),
    'workerd',
    path.join(catalogs, 'intl'),
  );
  return {
    formatDataWritten: written.map((file) => path.basename(file, '.json')).filter((name) => name !== TIME_ZONE_DATA_FILE),
    forced: Object.fromEntries(FORCED.map((code) => [code, readFormatData(code, FORMAT_DATA_SETS)])),
    nyOwnDate: { date: readPayload('date', 'ny') },
  };
}
