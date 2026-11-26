/**
 * `kept-date-keys`'s interval count against a `DateTimeFormat` that pairs an interval key without first reading every
 * key's first field, as FormatJS did before 8.x and a component's own install below 8.x still does (the preflight's
 * date floor is 7.8.0). A stand-in class under a fixture `from` install reads one key's first field once per range;
 * a second stand-in reads every key's first field once first, then the paired key's again, as 8.x does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { runWithInputFile } from '../../src/build/format-data.js';

const root = mkdtempSync(path.join(tmpdir(), 'i18n-kept-date-keys-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PROGRAM = fileURLToPath(new URL('../../src/build/kept-date-keys.ts', import.meta.url));

/** A component whose `@formatjs/intl-datetimeformat` is a stand-in: it prints the first skeleton's pattern, and its `formatRange` runs `range`. */
function standIn(name: string, range: string): string {
  const component = path.join(root, name);
  const dir = path.join(component, 'node_modules', '@formatjs', 'intl-datetimeformat');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@formatjs/intl-datetimeformat', version: '0.0.0-fixture', type: 'module', exports: { '.': './index.js' } }));
  writeFileSync(
    path.join(dir, 'index.js'),
    [
      'const data = new Map();',
      'const first = (fields) => fields[Object.keys(fields)[0]];',
      'export class DateTimeFormat {',
      '  static __addLocaleData(entry) { data.set(entry.locale, entry.data); }',
      '  constructor(locale) { this.data = data.get(locale); }',
      '  format() { return Object.values(this.data.formats.gregory)[0] ?? ""; }',
      `  formatRange() { const intervals = this.data.intervalFormats; ${range} return ""; }`,
      '}',
      '',
    ].join('\n'),
  );
  return component;
}

const entry = {
  locale: 'xx',
  data: {
    formats: { gregory: { yMMMd: 'd MMM y' } },
    intervalFormats: { intervalFormatFallback: '{0} – {1}', yMMMd: { d: 'd–d MMM y', y: 'd MMM y – d MMM y' }, Hm: { H: 'HH:mm–HH:mm' } },
  },
};

const keysFrom = (from: string): { skeletons: string[]; intervals: string[] } => {
  const [keys] = JSON.parse(runWithInputFile(PROGRAM, { entries: [entry], kept: [{ year: 'numeric', month: 'short', day: 'numeric' }], from }, 60_000)) as {
    skeletons: string[];
    intervals: string[];
  }[];
  return keys!;
};

describe('kept-date-keys counts interval reads by whether the class scans every key first', () => {
  it('keeps a key read once by a class that pairs it without a scan', () => {
    const { skeletons, intervals } = keysFrom(standIn('no-scan', 'first(intervals.yMMMd);'));
    expect(skeletons).toEqual(['yMMMd']);
    expect(intervals.sort()).toEqual(['intervalFormatFallback', 'yMMMd']);
  });

  it('keeps only the key read again by a class that scans every key first', () => {
    const scan = 'for (const fields of Object.values(intervals)) if (typeof fields === "object") first(fields); first(intervals.yMMMd);';
    expect(keysFrom(standIn('scan', scan)).intervals.sort()).toEqual(['intervalFormatFallback', 'yMMMd']);
  });
});
