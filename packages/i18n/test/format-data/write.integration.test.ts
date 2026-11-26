/**
 * `writeFormatData` (D13, option B): a Worker file exactly where `formatDataSets(tag, 'workerd')` is non-empty, each
 * set as its resolved locale's FormatJS data; a browser module per page language, empty for a language whose sets
 * are all on the browser allowlist (PD-44).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { browserFormatDataSets, readPayload, readTimeZoneData, runWithInputFile, writeFormatData } from '../../src/build/format-data.js';
import * as build from '../../src/build/index.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { BROWSER_ALLOWLIST, LANGUAGES } from '../../src/registry/languages.js';
import { I18nError } from '../../src/shared/errors.js';
import { UTC_ALIAS } from '../../src/shared/format/date.js';
import type { FormatData } from '../../src/shared/format-data.js';

const root = mkdtempSync(path.join(tmpdir(), 'i18n-format-data-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CODES = LANGUAGES.map((l) => l.code);
interface DateEntry {
  readonly locale: string;
  readonly data: {
    formats: { gregory: Record<string, string> };
    calendarData?: Record<string, unknown>;
    intervalFormats: Record<string, unknown>;
    timeZoneName?: Record<string, unknown>;
  };
}
const locales = (data: FormatData, set: keyof FormatData): string[] =>
  (data[set] as { locale: string }[] | undefined)?.map((entry) => entry.locale) ?? [];

describe('writeFormatData for workerd', () => {
  const dir = path.join(root, 'workerd');
  let written: string[] = [];
  beforeAll(() => {
    written = writeFormatData(CODES, 'workerd', dir);
  }, 120_000);
  const read = (code: string) => JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf8')) as FormatData;

  it('writes a file exactly for each language whose formatDataSets is non-empty: 106, and no time-zone data', () => {
    const expected = CODES.filter((code) => formatDataSets(code, 'workerd').length > 0).map((code) => `${code}.json`);
    expect(readdirSync(dir).sort()).toEqual(expected.sort());
    expect(written).toHaveLength(106);
  });

  it('keeps a date set to what KEPT_DATE_OPTIONS print: hy’s skeletons, interval formats and UTC’s zone names', () => {
    const [full] = readPayload('date', 'hy') as DateEntry[];
    const [kept] = read('hy').date as DateEntry[];
    const fullSkeletons = Object.keys(full?.data.formats.gregory ?? {});
    const keptSkeletons = Object.keys(kept?.data.formats.gregory ?? {});
    expect(fullSkeletons.length).toBeGreaterThan(100);
    // In FormatJS's order, each with its own pattern: FormatJS takes the first of two equally near skeletons.
    expect(keptSkeletons).toEqual(fullSkeletons.filter((skeleton) => keptSkeletons.includes(skeleton)));
    expect(keptSkeletons).toEqual(expect.arrayContaining(['yMMMd', 'MMMd', 'yMMMM', 'hm', 'Hm']));
    // 60 of hy's table at 267 kept sets; a ceiling well under the whole table catches pruning that keeps too much.
    expect(keptSkeletons.length).toBeLessThan(70);
    for (const skeleton of keptSkeletons) expect(kept?.data.formats.gregory[skeleton]).toBe(full?.data.formats.gregory[skeleton]);
    expect(Object.keys(kept?.data.intervalFormats ?? {})).toContain('intervalFormatFallback');
    expect(Object.keys(kept?.data.timeZoneName ?? {})).toEqual(Object.keys(full?.data.timeZoneName ?? {}).filter((zone) => UTC_ALIAS.test(zone)));
    // hy prefers the Gregorian calendar, so the ISO 8601 calendar's own patterns and data are dropped.
    expect(Object.keys(full?.data.formats ?? {})).toContain('iso8601');
    expect(Object.keys(kept?.data.formats ?? {})).toEqual(['gregory']);
    expect(Object.keys(full?.data.calendarData ?? {})).toContain('iso8601');
    expect(Object.keys(kept?.data.calendarData ?? {})).not.toContain('iso8601');
    // The styles and every other field are FormatJS's own.
    const rest = { formats: {}, calendarData: {}, intervalFormats: {}, timeZoneName: {} };
    expect({ ...kept?.data, ...rest }).toEqual({ ...full?.data, ...rest });
  });

  it('holds exactly the listed sets, each non-empty', () => {
    for (const code of CODES.filter((c) => formatDataSets(c, 'workerd').length > 0)) {
      const data = read(code);
      expect(Object.keys(data), code).toEqual(formatDataSets(code, 'workerd'));
      for (const payload of Object.values(data)) expect(payload.length, code).toBeGreaterThan(0);
    }
  });

  it('writes the resolved locale’s data: kmr’s as ku’s, new’s as ne’s', () => {
    expect(locales(read('kmr'), 'number')).toEqual(['ku']);
    expect(locales(read('new'), 'date')).toEqual(['ne']);
    expect(locales(read('hy'), 'date')).toEqual(['hy']);
  });

  it('writes nothing for ace (every set resolves to id) or a pseudo tag, whose own language (en, ar) workerd prints', () => {
    expect(writeFormatData(['ace', 'en-XA', 'ar-XB'], 'workerd', path.join(root, 'none'))).toEqual([]);
  });
});

describe('writeFormatData for a browser page', () => {
  const dir = path.join(root, 'browser');

  it('bundles the sets off the allowlist, only those the page asks for, registering them through the package', () => {
    const [file] = writeFormatData(['hy'], 'browser', dir, { sets: ['number'] });
    const module = readFileSync(file ?? '', 'utf8');
    expect(module).toContain(`import { registerFormatData } from '@galanov-and-co/i18n';`);
    expect(module).toContain(`import { NumberFormat } from '@formatjs/intl-numberformat';`);
    expect(module).not.toContain('@formatjs/intl-datetimeformat');
    expect(module).toMatch(/^registerFormatData\("hy", \{"number":\[\{"data":/m);
  });

  it('drops the ISO 8601 calendar’s own patterns and data of a language preferring another, and keeps every other field: hy', () => {
    const [file] = writeFormatData(['hy'], 'browser', path.join(dir, 'iso'), { sets: ['date'] });
    const json = /^registerFormatData\("hy", (.*), \{ date: DateTimeFormat \}\);$/m.exec(readFileSync(file ?? '', 'utf8'))?.[1];
    const [bundled] = (JSON.parse(json ?? '{}') as FormatData).date as DateEntry[];
    const [full] = readPayload('date', 'hy') as DateEntry[];
    expect(Object.keys(bundled?.data.formats ?? {})).toEqual(['gregory']);
    expect(Object.keys(bundled?.data.calendarData ?? {})).not.toContain('iso8601');
    expect(bundled?.data.formats.gregory).toEqual(full?.data.formats.gregory);
    expect({ ...bundled?.data, formats: {}, calendarData: {} }).toEqual({ ...full?.data, formats: {}, calendarData: {} });
  });

  it('writes an empty module for de, whose every set is on the allowlist', () => {
    expect(BROWSER_ALLOWLIST['de']).toEqual(['plural', 'number', 'date', 'relativeTime', 'list']);
    expect(browserFormatDataSets('de')).toEqual([]);
    const [file] = writeFormatData(['de'], 'browser', dir);
    expect(readFileSync(file ?? '', 'utf8')).toBe('// Generated by writeFormatData for de. Do not edit.\nexport {};\n');
  });

  it('bundles an allowlisted language’s sets that are off the allowlist (ar: date and list)', () => {
    expect(browserFormatDataSets('ar')).toEqual(['date', 'list']);
    expect(browserFormatDataSets('hy')).toEqual(['number', 'date', 'relativeTime', 'list']);
  });

  it('bundles a pseudo-locale’s page as its own language’s: ar-XB as ar (date and list), en-XA as en (nothing; PD-108)', () => {
    expect(browserFormatDataSets('ar-XB')).toEqual(['date', 'list']);
    expect(browserFormatDataSets('ar-XB')).toEqual(browserFormatDataSets('ar'));
    expect(browserFormatDataSets('en-XA')).toEqual([]);
    expect(browserFormatDataSets('en-XA')).toEqual(browserFormatDataSets('en'));
    const [file] = writeFormatData(['ar-XB'], 'browser', dir);
    const module = readFileSync(file ?? '', 'utf8');
    expect(module).toContain(`import { DateTimeFormat } from '@formatjs/intl-datetimeformat';`);
    expect(module).toContain(`import ListFormat from '@formatjs/intl-listformat';`);
    expect(module).toMatch(/^registerFormatData\("ar-XB", \{"date":\[\{"data":.*"locale":"ar"\}\],"list":\[/m);
  });

  it('takes a tag that is not a pseudo-locale as itself: pt-BR, outside the registry and the allowlist, bundles every set', () => {
    expect(browserFormatDataSets('pt-BR')).toEqual(['number', 'date', 'relativeTime', 'list']);
    expect(browserFormatDataSets('pt')).toEqual([]);
  });

  it('is what the ./build entry exports, with localeChain, the order every data file is looked up in', () => {
    expect(build.browserFormatDataSets).toBe(browserFormatDataSets);
    expect(build.localeChain('kmr')).toEqual(['kmr', 'ku']);
    expect(build.localeChain('zh-Hant-HK')).toEqual(['zh-Hant-HK', 'zh-Hant', 'zh']);
    expect(build.localeChain('ar-XB')).toEqual(['ar-XB', 'ar']);
  });

  it('bundles FormatJS’s time-zone data with a date module only when asked: timeZones (PD-88)', () => {
    const optedOut = path.join(root, 'browser-no-tz');
    const [plain] = writeFormatData(['hy'], 'browser', optedOut, { sets: ['date'] });
    expect(readdirSync(optedOut)).toEqual(['hy.js']);
    expect(readFileSync(plain ?? '', 'utf8')).not.toContain('_tz.js');

    const optedIn = path.join(root, 'browser-tz');
    const written = writeFormatData(['hy', 'de'], 'browser', optedIn, { sets: ['date'], timeZones: true });
    expect(written.map((file) => path.basename(file))).toEqual(['hy.js', 'de.js', '_tz.js']);
    expect(readFileSync(path.join(optedIn, 'hy.js'), 'utf8')).toContain(`import './_tz.js';`);
    expect(readFileSync(path.join(optedIn, 'de.js'), 'utf8')).not.toContain('_tz.js');
    expect(readFileSync(path.join(optedIn, '_tz.js'), 'utf8')).toContain(`DateTimeFormat.__addTZData(${JSON.stringify(readTimeZoneData())});`);

    // A page bundling no date set gets no time-zone data, whatever it asks.
    const numberOnly = path.join(root, 'browser-tz-number');
    expect(writeFormatData(['hy'], 'browser', numberOnly, { sets: ['number'], timeZones: true }).map((f) => path.basename(f))).toEqual(['hy.js']);
  });
});

describe('runWithInputFile, how writeFormatData runs kept-date-keys', () => {
  const programs = path.join(root, 'programs');
  const program = (name: string, source: string): string => {
    mkdirSync(programs, { recursive: true });
    const file = path.join(programs, `${name}.mjs`);
    writeFileSync(file, source);
    return file;
  };
  /** Runs `run` with TMPDIR, which `tmpdir()` reads per call, at a fresh directory, and returns that directory. */
  const inFreshTmpdir = (run: () => void): string => {
    const fresh = mkdtempSync(path.join(root, 'tmpdir-'));
    const before = process.env['TMPDIR'];
    process.env['TMPDIR'] = fresh;
    try {
      run();
    } finally {
      if (before === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = before;
    }
    return fresh;
  };

  it('gives kept-date-keys its input in a file with stdin closed: hy’s skeleton for a year, short month and day', () => {
    const [entry] = readPayload('date', 'hy') as DateEntry[];
    const keptDateKeys = path.join(import.meta.dirname, '../../src/build/kept-date-keys.ts');
    const kept = [{ year: 'numeric', month: 'short', day: 'numeric' }];
    const printed = runWithInputFile(keptDateKeys, { entries: [entry], kept }, 60_000);
    expect((JSON.parse(printed) as { skeletons: string[] }[])[0]?.skeletons).toEqual(['yMMMd']);
  });

  it('passes the input as the one argument, closes stdin, and removes the file’s directory once the program exits', () => {
    const echo = program('echo', `import { readFileSync } from 'node:fs';
const file = process.argv[2];
process.stdout.write(JSON.stringify({ file, input: JSON.parse(readFileSync(file, 'utf8')), stdin: readFileSync(0, 'utf8') }));`);
    let printed = '';
    const fresh = inFreshTmpdir(() => {
      printed = runWithInputFile(echo, { entries: [] }, 60_000);
    });
    const { file, input, stdin } = JSON.parse(printed) as { file: string; input: unknown; stdin: string };
    expect(input).toEqual({ entries: [] });
    expect(stdin).toBe('');
    // Made under TMPDIR as it stands at the call: the timeout test below finds the directory only there.
    expect(path.dirname(path.dirname(file))).toBe(fresh);
    expect(existsSync(path.dirname(file))).toBe(false);
  });

  it('throws I18nError naming the program when it runs past the timeout, and removes the file’s directory', () => {
    // The directory is found through TMPDIR, never through the child: a loaded runner can kill it before it has done
    // anything.
    const stall = program('stall', `setInterval(() => {}, 1000);`);
    const fresh = inFreshTmpdir(() => {
      expect(() => runWithInputFile(stall, {}, 1000)).toThrow(new I18nError('stall did not finish within 1 s'));
    });
    expect(readdirSync(fresh)).toEqual([]);
  });

  it('throws I18nError naming the program with the end of what it printed on stderr when it fails', () => {
    const fail = program('fail', `process.stderr.write('no entries'); process.exit(1);`);
    expect(() => runWithInputFile(fail, {}, 60_000)).toThrow(new I18nError('fail failed: no entries'));
  });

  it('names an uncaught error’s type and message in full when its stack runs past the end it keeps', () => {
    // As kept-date-keys fails on an intl-datetimeformat below 7.8.0: a RangeError under a stack longer than the tail.
    const deep = program('deep', `Error.stackTraceLimit = 100;
const deep = (n) => { if (n === 0) throw new RangeError('Calendar "persian" is not supported'); deep(n - 1); };
deep(60);`);
    expect(() => runWithInputFile(deep, {}, 60_000)).toThrow(/^deep failed: RangeError: Calendar "persian" is not supported; stderr ends: [\s\S]*Node\.js v[\d.]+$/);
  });

  it('names the uncaught error, not an error-like line the program printed before it, and bounds that line', () => {
    const decoy = program('decoy', `Error.stackTraceLimit = 100;
process.stderr.write('Error: a warning the program printed\\n');
const deep = (n) => { if (n === 0) throw new RangeError('x'.repeat(2000)); deep(n - 1); };
deep(60);`);
    expect(() => runWithInputFile(decoy, {}, 60_000)).toThrow(new RegExp(`^decoy failed: RangeError: x{488}…; stderr ends: `));
  });

  it('cuts the error line by code point, never inside a surrogate pair', () => {
    const astral = program('astral', `Error.stackTraceLimit = 100;
const deep = (n) => { if (n === 0) throw new RangeError('x'.repeat(487) + '\\u{1F600}'.repeat(100)); deep(n - 1); };
deep(60);`);
    expect(() => runWithInputFile(astral, {}, 60_000)).toThrow(new RegExp(`^astral failed: RangeError: x{487}\u{1F600}…; stderr ends: `, 'u'));
  });

  it('throws I18nError naming the program’s exit status and signal when it fails printing nothing on stderr', () => {
    const silent = program('silent', `process.exit(3);`);
    expect(() => runWithInputFile(silent, {}, 60_000)).toThrow(new I18nError('silent failed: exit status 3, signal null, nothing on stderr'));
  });
});
