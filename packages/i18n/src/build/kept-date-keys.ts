/**
 * A program, not a module: `writeFormatData` runs it as its own Node process (`keptDateKeys` in `format-data.ts`), so
 * the FormatJS `DateTimeFormat` it fills with marker data is never the one the build formats with.
 *
 * It reads `{ entries, kept, from }` from the JSON file named by its one argument, never stdin: FormatJS date entries (`{ locale, data }`, as `locale-data/<tag>.js` adds
 * them), option sets, and the directory to resolve `DateTimeFormat` from (the one the entries were read from; this
 * package's own install when absent). It prints, per entry, the `formats.gregory` skeletons a FormatJS `DateTimeFormat` chooses
 * for those option sets and the `intervalFormats` keys it pairs with them and with the language's styles. It asks
 * FormatJS rather than repeating its matching:
 * - Each skeleton's pattern is replaced by a quoted marker, so what a formatter prints names the skeleton it chose:
 *   FormatJS chooses by the skeleton alone and prints the pattern beside it.
 * - Then, with only the chosen skeletons, each interval entry's fields are read through getters: FormatJS reads an
 *   entry's fields only to parse the ranges of a skeleton or style it paired the entry with.
 */
import type * as DateTimeFormatModule from '@formatjs/intl-datetimeformat';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface DateData {
  readonly formats: { readonly gregory: Record<string, string> };
  readonly intervalFormats: Record<string, unknown>;
}
interface Entry {
  readonly locale: string;
  readonly data: DateData;
}

const { entries, kept, from } = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')) as {
  entries: Entry[];
  kept: Intl.DateTimeFormatOptions[];
  /** The directory the entries' FormatJS was resolved from; absent for this package's own install. */
  from?: string;
};
const DATE_PACKAGE = '@formatjs/intl-datetimeformat';
const specifier = from === undefined ? DATE_PACKAGE : pathToFileURL(createRequire(path.join(from, 'noop.js')).resolve(DATE_PACKAGE)).href;
const { DateTimeFormat } = (await import(specifier)) as typeof DateTimeFormatModule;
const Class = DateTimeFormat as unknown as {
  new (locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat;
  __addLocaleData(entry: Entry): void;
};
const MARKER = /⟦(\d+)⟧/g;

const keys = entries.map(({ locale, data }) => {
  const skeletons = Object.keys(data.formats.gregory);
  const markers = Object.fromEntries(skeletons.map((skeleton, index) => [skeleton, `'⟦${String(index)}⟧'`]));
  Class.__addLocaleData({ locale, data: { ...data, formats: { ...data.formats, gregory: markers } } });
  const chosen = new Set<string>();
  for (const options of kept) {
    const printed = new Class(locale, { ...options, timeZone: 'UTC' }).format(0);
    for (const [, index] of printed.matchAll(MARKER)) chosen.add(skeletons[Number(index)] ?? '');
  }

  const intervals = new Set(['intervalFormatFallback']);
  const watched = Object.fromEntries(
    Object.entries(data.intervalFormats).map(([key, fields]) => {
      if (typeof fields !== 'object' || fields === null) return [key, fields];
      const getters = Object.entries(fields as Record<string, unknown>).map(([field, pattern]) => [field, { enumerable: true, get: () => (intervals.add(key), pattern) }]);
      return [key, Object.defineProperties({}, Object.fromEntries(getters) as PropertyDescriptorMap)];
    }),
  );
  const gregory = Object.fromEntries([...chosen].map((skeleton) => [skeleton, data.formats.gregory[skeleton] ?? '']));
  // Adding parses the styles; a formatter's construction parses the chosen skeletons.
  Class.__addLocaleData({ locale, data: { ...data, formats: { ...data.formats, gregory }, intervalFormats: watched } });
  new Class(locale, { timeZone: 'UTC' }).format(0);
  return { skeletons: [...chosen], intervals: [...intervals] };
});
process.stdout.write(JSON.stringify(keys));
