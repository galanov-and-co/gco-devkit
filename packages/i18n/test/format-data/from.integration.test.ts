/**
 * `writeFormatData`'s `from` (gco-devkit#893): the data comes from the FormatJS install a directory resolves, so a
 * component's data is its own release, which its own classes load. The fixture install re-exports this package's
 * FormatJS classes, but its `hy` date data and its time-zone data are its own, and its `DateTimeFormat` entry
 * records each process that imports it.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { readPayload, writeFormatData } from '../../src/build/format-data.js';
import * as build from '../../src/build/index.js';
import { I18nError } from '../../src/shared/errors.js';

const require = createRequire(import.meta.url);
const root = mkdtempSync(path.join(tmpdir(), 'i18n-format-data-from-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface DateEntry {
  readonly locale: string;
  readonly data: { formats: { gregory: Record<string, string> }; timeZoneName?: Record<string, unknown> };
}

const MARKED = "'FIXTURE' d MMM y";
const LOG = path.join(root, 'imported.log');
const component = path.join(root, 'component');

/** A FormatJS package under `component/node_modules`: this package's classes, with `hy`'s data written by `hy`. */
function fixturePackage(pkg: string, hy: string, extra: Record<string, string> = {}): void {
  const dir = path.join(component, 'node_modules', pkg);
  mkdirSync(path.join(dir, 'locale-data'), { recursive: true });
  const exportsMap = { '.': './index.js', './locale-data/*': './locale-data/*', ...Object.fromEntries(Object.keys(extra).map((file) => [`./${file}`, `./${file}`])) };
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: pkg, version: '0.0.0-fixture', type: 'module', exports: exportsMap }));
  const real = pathToFileURL(require.resolve(pkg)).href;
  writeFileSync(
    path.join(dir, 'index.js'),
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(LOG)}, ${JSON.stringify(`${pkg}\n`)});\nexport * from ${JSON.stringify(real)};\n`,
  );
  writeFileSync(path.join(dir, 'locale-data', 'hy.js'), hy);
  for (const [file, content] of Object.entries(extra)) writeFileSync(path.join(dir, file), content);
}

const [ownDate] = readPayload('date', 'hy') as DateEntry[];
const marked = structuredClone(ownDate) as DateEntry;
marked.data.formats.gregory['yMMMd'] = MARKED;
fixturePackage('@formatjs/intl-datetimeformat', `Intl.DateTimeFormat.__addLocaleData(${JSON.stringify(marked)});\n`, {
  'add-golden-tz.js': `Intl.DateTimeFormat.__addTZData(${JSON.stringify({ zones: ['Africa/Accra|FIXTURE'] })});\n`,
});
for (const pkg of ['@formatjs/intl-numberformat', '@formatjs/intl-relativetimeformat', '@formatjs/intl-listformat']) {
  fixturePackage(pkg, readFileSync(require.resolve(`${pkg}/locale-data/hy.js`), 'utf8'));
}

describe('writeFormatData from a component’s own install', () => {
  it('writes a Worker’s data from that install, and trims its dates with that install’s DateTimeFormat', () => {
    expect(ownDate?.data.formats.gregory['yMMMd']).not.toBe(MARKED);
    writeFileSync(LOG, '');
    const [file] = writeFormatData(['hy'], 'workerd', path.join(root, 'workerd'), { from: component });

    const [date] = (JSON.parse(readFileSync(file ?? '', 'utf8')) as { date: DateEntry[] }).date;
    expect(date?.data.formats.gregory['yMMMd']).toBe(MARKED);
    // The kept-date-keys child imported the fixture's DateTimeFormat, not this package's.
    expect(readFileSync(LOG, 'utf8')).toContain('@formatjs/intl-datetimeformat\n');
  });

  it('writes a browser page’s data and time zones from that install', () => {
    const dir = path.join(root, 'browser');
    writeFormatData(['hy'], 'browser', dir, { from: component, timeZones: true });

    expect(readFileSync(path.join(dir, 'hy.js'), 'utf8')).toContain(JSON.stringify(MARKED));
    expect(readFileSync(path.join(dir, '_tz.js'), 'utf8')).toContain('"Africa/Accra|FIXTURE","Africa/Abidjan|FIXTURE"');
  });

  it('states, on the ./build entry, that writeFormatData takes `from`, for a tool to check before passing it', () => {
    expect((build as Record<string, unknown>)['WRITE_FORMAT_DATA_TAKES_FROM']).toBe(true);
  });

  it('refuses an install missing a package a set needs, naming the package and the directory, even when NODE_PATH reaches it', () => {
    // Only DateTimeFormat is installed there; `hy` in a Worker needs all four. NODE_PATH is set to a directory holding
    // the missing packages, as pnpm sets it for every bin it runs, so that Node alone would resolve them.
    const partial = path.join(root, 'partial');
    const dir = path.join(partial, 'node_modules', '@formatjs', 'intl-datetimeformat');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@formatjs/intl-datetimeformat', version: '0.0.0-fixture', exports: { '.': './index.js' } }));
    writeFileSync(path.join(dir, 'index.js'), '');
    let pkgRoot = path.dirname(require.resolve('@formatjs/intl-numberformat'));
    while (path.basename(pkgRoot) !== 'intl-numberformat') pkgRoot = path.dirname(pkgRoot);
    const nodePath = process.env['NODE_PATH'];
    const initPaths = (): void => (Module as unknown as { _initPaths(): void })._initPaths();
    process.env['NODE_PATH'] = path.dirname(path.dirname(pkgRoot));
    initPaths();
    try {
      expect(createRequire(path.join(partial, 'noop.js')).resolve('@formatjs/intl-numberformat')).toContain(pkgRoot);
      expect(() => writeFormatData(['hy'], 'workerd', path.join(root, 'partial-out'), { from: partial })).toThrow(
        new I18nError(`@formatjs/intl-numberformat does not resolve from ${partial}; install it there to write its number data`),
      );
    } finally {
      if (nodePath === undefined) delete process.env['NODE_PATH'];
      else process.env['NODE_PATH'] = nodePath;
      initPaths();
    }
  });

  it('writes from this package’s own install without `from`', () => {
    const [file] = writeFormatData(['hy'], 'workerd', path.join(root, 'own'));
    const [date] = (JSON.parse(readFileSync(file ?? '', 'utf8')) as { date: DateEntry[] }).date;
    expect(date?.data.formats.gregory['yMMMd']).toBe(ownDate?.data.formats.gregory['yMMMd']);
  });
});
