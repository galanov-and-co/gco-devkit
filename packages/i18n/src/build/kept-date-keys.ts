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
 *   entry's fields to parse the ranges of a skeleton or style it paired the entry with (from 8.x a skeleton's at its
 *   first range, so each kept option set formats one), and, from 8.x, each entry's first field once more to build the
 *   table it matches a skeleton without an exact key against, which is not counted.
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
/** An instant whose every field differs from the epoch's: 2001-02-02T03:04:05.006Z. */
const RANGE_END = Date.UTC(2001, 1, 2, 3, 4, 5, 6);

const keys = entries.map(({ locale, data }) => {
  const skeletons = Object.keys(data.formats.gregory);
  const markers = Object.fromEntries(skeletons.map((skeleton, index) => [skeleton, `'⟦${String(index)}⟧'`]));
  Class.__addLocaleData({ locale, data: { ...data, formats: { ...data.formats, gregory: markers } } });
  const chosen = new Set<string>();
  for (const options of kept) {
    const printed = new Class(locale, { ...options, timeZone: 'UTC' }).format(0);
    for (const [, index] of printed.matchAll(MARKER)) chosen.add(skeletons[Number(index)] ?? '');
  }

  // Per interval key, how often its first field was read, and the keys with another field read. From 8.x, FormatJS
  // matches an interval it has no exact key for by first reading each key's first field once (its candidate table);
  // the entry it then pairs is read again. So where every key's first field was read, a key counts from its second.
  const firstReads = new Map<string, number>();
  const otherRead = new Set<string>();
  const watched = Object.fromEntries(
    Object.entries(data.intervalFormats).map(([key, fields]) => {
      if (typeof fields !== 'object' || fields === null) return [key, fields];
      const getters = Object.entries(fields as Record<string, unknown>).map(([field, pattern], index) => [
        field,
        { enumerable: true, get: () => (index === 0 ? firstReads.set(key, (firstReads.get(key) ?? 0) + 1) : otherRead.add(key), pattern) },
      ]);
      return [key, Object.defineProperties({}, Object.fromEntries(getters) as PropertyDescriptorMap)];
    }),
  );
  const gregory = Object.fromEntries([...chosen].map((skeleton) => [skeleton, data.formats.gregory[skeleton] ?? '']));
  // Adding parses the styles; a formatter's construction parses the chosen skeletons, and from 8.x its first range
  // their ranges, so each kept option set formats one range differing in every field.
  Class.__addLocaleData({ locale, data: { ...data, formats: { ...data.formats, gregory }, intervalFormats: watched } });
  new Class(locale, { timeZone: 'UTC' }).format(0);
  for (const options of kept) new Class(locale, { ...options, timeZone: 'UTC' }).formatRange(0, RANGE_END);
  const fielded = Object.entries(data.intervalFormats).filter(([, fields]) => typeof fields === 'object' && fields !== null && Object.keys(fields).length > 0);
  const scanned = fielded.length > 0 && fielded.every(([key]) => (firstReads.get(key) ?? 0) > 0);
  const intervals = new Set(['intervalFormatFallback', ...otherRead]);
  for (const [key, reads] of firstReads) if (reads >= (scanned ? 2 : 1)) intervals.add(key);
  return { skeletons: [...chosen], intervals: [...intervals] };
});
process.stdout.write(JSON.stringify(keys));
