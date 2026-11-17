/**
 * The reference `kept-dates.integration.test.ts` compares a Worker's add-on languages with: each language's whole
 * FormatJS date data and FormatJS's golden time-zone data, which 3.1.0 loaded in a Worker, so FormatJS formats in the
 * zone itself. A process of its own, since FormatJS keeps one table per locale; reads the built package (`dist/`).
 * Reads `{ codes, deep, wide }` from the JSON file named by its one argument and prints `printed` for each of `keptCases`, one language loaded at a time;
 * given `shapes` too, it prints `partsPrinted` for each of `shapeCases` instead.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type * as BuildFormatDataModule from '../../src/build/format-data.js';
import type * as KeptDatesModule from '../../src/shared/format/kept-dates.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import type * as SharedFormatDataModule from '../../src/shared/format-data.js';
import type * as SharedModule from '../../src/shared/index.js';
import { keptCases, partsPrinted, printed, shapeCases } from './kept-dates-cases.ts';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(path.join(dist, file)).href)) as T;
const shared = await load<typeof SharedModule>('index.js');
const build = await load<typeof BuildFormatDataModule>(path.join('build', 'format-data.js'));
const { dropFormatData } = await load<typeof SharedFormatDataModule>(path.join('shared', 'format-data.js'));
const { KEPT_DATE_OPTIONS } = await load<typeof KeptDatesModule>(path.join('shared', 'format', 'kept-dates.js'));

const { codes, deep, wide, shapes } = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')) as { codes: string[]; deep: string[]; wide: boolean; shapes?: Intl.DateTimeFormatOptions[] };
const Class = DateTimeFormat as unknown as FormatJsClass & { __addTZData(data: unknown): void };
Class.__addTZData(build.readTimeZoneData('golden'));
const out = codes.flatMap((code): (string | [string, string][])[] => {
  shared.registerFormatData(code, build.readFormatData(code, ['date']), { date: Class });
  const format = (c: { code: string; options: Intl.DateTimeFormatOptions; zone: string }) =>
    shared.getDateTimeFormat(shared.toLocaleTag(c.code), { ...c.options, timeZone: c.zone });
  const texts =
    shapes === undefined
      ? keptCases([code], KEPT_DATE_OPTIONS, deep, wide).map((c) => printed(format(c), c).text)
      : shapeCases([code], shapes).map((c) => partsPrinted(format(c), c));
  dropFormatData(code);
  return texts;
});
process.stdout.write(JSON.stringify(out));
