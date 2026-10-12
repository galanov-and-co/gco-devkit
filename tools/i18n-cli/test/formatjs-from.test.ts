/**
 * gco-devkit#893: sync reads a component's FormatJS from the component's own install, so the data it writes is the
 * release the component's classes load. A component older than the tool's own FormatJS syncs, with its own data; one
 * with no install of its own takes the tool's, and sync says so.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

import * as i18nBuild from '@galanov-and-co/i18n/build';
import { MOBILE_DATA_PACKAGES } from '@galanov-and-co/i18n/build';

import { SET_PACKAGES } from '../src/formatjs.js';
import { resolveSpec } from '../src/preflight/spec.js';
import { DATA_PACKAGES, RUNTIME, versionProblems } from '../src/preflight/versions.js';
import { readProduct } from '../src/product.js';
import { FROM_TOOL, copyFixture, lines, runPreflight, runSync } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

/** The tool's own FormatJS: the install i18n's `writeFormatData` resolves by default, and the tool's for a mobile app. */
const cliRequire = createRequire(import.meta.url);
const i18nRequire = createRequire(cliRequire.resolve('@galanov-and-co/i18n/build'));
const toolRequire = (pkg: string): NodeJS.Require => (pkg === '@formatjs/intl-pluralrules' ? cliRequire : i18nRequire);
const DATE = '@formatjs/intl-datetimeformat';
const MARK = "'OWN' d MMM y";

/** A release below the tool's for each package, so the old comparison would refuse it. */
const older = (pkg: string): string => {
  const [major] = (DATA_PACKAGES.find((d) => d.pkg === pkg)?.version ?? '1.0.0').split('.');
  return `${major}.0.0-own`;
};

/** The release below which sync refuses to write a web page's or a Worker's date data from its own install. */
const DATE_FLOOR = '7.8.0';

/**
 * An install of `pkgs` in `dir` of `root`, each at an older release than the tool's unless `versions` names one: the
 * tool's classes, re-exported, and the `locale-data` files of `languages` copied from the tool's install. Arabic date
 * data is marked, so the bytes sync writes show whose install they came from.
 */
function ownInstall(
  root: string,
  dir: string,
  pkgs: readonly string[],
  languages: readonly string[],
  versions: Readonly<Record<string, string>> = {},
): void {
  for (const pkg of pkgs) {
    const real = path.dirname(toolRequire(pkg).resolve(pkg));
    const at = path.join(root, dir, 'node_modules', pkg);
    mkdirSync(path.join(at, 'locale-data'), { recursive: true });
    const exportsMap = { '.': './index.js', './add-golden-tz.js': './add-golden-tz.js', './locale-data/*': './locale-data/*' };
    writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: pkg, version: versions[pkg] ?? older(pkg), type: 'module', exports: exportsMap }));
    const entry = JSON.stringify(pathToFileURL(path.join(real, 'index.js')).href);
    const named = pkg === DATE || pkg === '@formatjs/intl-numberformat' || pkg === '@formatjs/intl-pluralrules';
    writeFileSync(path.join(at, 'index.js'), named ? `export * from ${entry};\n` : `export { default } from ${entry};\nexport * from ${entry};\n`);
    if (existsSync(path.join(real, 'add-golden-tz.js'))) cpSync(path.join(real, 'add-golden-tz.js'), path.join(at, 'add-golden-tz.js'));
    for (const file of readdirSync(path.join(real, 'locale-data'))) {
      if (!languages.includes(file.replace(/\.js$/, ''))) continue;
      const source = readFileSync(path.join(real, 'locale-data', file), 'utf8');
      if (pkg !== DATE || file !== 'ar.js') {
        writeFileSync(path.join(at, 'locale-data', file), source);
        continue;
      }
      const payload: { data: { formats: { gregory: Record<string, string> } } }[] = [];
      vm.runInNewContext(source, { Intl: { DateTimeFormat: { __addLocaleData: (...data: typeof payload) => payload.push(...data) } } });
      for (const entryData of payload) entryData.data.formats.gregory['yMMMd'] = MARK;
      writeFileSync(path.join(at, 'locale-data', file), payload.map((p) => `Intl.DateTimeFormat.__addLocaleData(${JSON.stringify(p)});\n`).join(''));
    }
  }
}

/** Every file sync wrote under the frontend's format-data directories, with its text. */
function formatDataFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const dir of ['frontend/public/_i18n/intl', 'frontend/src/i18n/intl']) {
    const at = path.join(root, dir);
    if (!existsSync(at)) continue;
    for (const file of readdirSync(at)) files.set(`${dir}/${file}`, readFileSync(path.join(at, file), 'utf8'));
  }
  return files;
}

const WEB_LANGUAGES = ['en', 'fr', 'az', 'ar', 'ru'];
const marked = (root: string): string[] => [...formatDataFiles(root)].filter(([, text]) => text.includes(JSON.stringify(MARK).slice(1, -1))).map(([file]) => file);

describe('sync reads FormatJS from each component’s own install', () => {
  it('a web page older than the tool’s FormatJS syncs, with its own install’s data', () => {
    const root = copyFixture('web-only', { formatJs: false });
    // Number, relative-time and list data older than the tool's; date at the floor own date data is held to.
    ownInstall(root, 'frontend', SET_PACKAGES.map(([, pkg]) => pkg), WEB_LANGUAGES, { [DATE]: DATE_FLOOR });

    expect(runPreflight(root, 'sync')).toEqual([]);
    const result = runSync(root);
    expect(result.fromTool).toEqual([]);
    expect(runPreflight(root, 'doctor').filter((p) => p.key?.startsWith('@formatjs/'))).toEqual([]);
    // ar-XB's page loads ar's date data (PD-108): the component's own release's, marked.
    expect(marked(root)).toEqual(['frontend/src/i18n/intl/ar-XB.js']);
  });

  it('a web page with no install of its own takes the tool’s, says so, and is held to the tool’s release', () => {
    const root = copyFixture('web-only', { formatJs: false });
    // Installed above the component, at the product root: the component resolves it, so it is its own.
    ownInstall(root, '.', SET_PACKAGES.map(([, pkg]) => pkg), WEB_LANGUAGES, { [DATE]: DATE_FLOOR });
    expect(runSync(root).fromTool).toEqual([]);

    // A package.json alone resolves nothing: the tool's install writes the data, unmarked, and sync says so.
    const bare = copyFixture('web-only');
    const out = run('sync', '--root', bare);
    expect(out).toMatchObject({ status: 0, stderr: '' });
    expect(out.stdout).toContain(FROM_TOOL('web'));
    expect(marked(bare)).toEqual([]);
    expect(formatDataFiles(bare).size).toBeGreaterThan(0);

    // With one package missing from the component's own install, it takes the tool's for all, and the old floor holds.
    const partial = copyFixture('web-only', { formatJs: false });
    ownInstall(partial, 'frontend', [DATE], WEB_LANGUAGES);
    expect(lines(runPreflight(partial, 'sync'))).toContainEqual(expect.stringMatching(new RegExp(`^frontend/package.json ${DATE}: installed ${older(DATE)}; web loads the date data sync writes with `)));
  });

  it('a web page’s own date install below 7.8.0 is refused, naming the page, the release and the floor', () => {
    const root = copyFixture('web-only', { formatJs: false });
    ownInstall(root, 'frontend', SET_PACKAGES.map(([, pkg]) => pkg), WEB_LANGUAGES, { [DATE]: '7.5.2' });
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `frontend/package.json ${DATE}: installed 7.5.2; sync writes web's date data from this install, which needs ${DATE_FLOOR} or later. | use intl-datetimeformat ${DATE_FLOOR} or later: install ${DATE} ^${DATE_FLOOR} there.`,
    ]);
  });

  it('a Worker’s own date install below 7.8.0 is refused the same way', () => {
    const root = copyFixture('web-mobile-worker', { formatJs: false });
    // Tier 1 brings in languages whose date data workerd lacks (az, hy, ps and more), so sync writes it for the Worker.
    const specFile = path.join(root, '.gco.spec.json');
    const spec = JSON.parse(readFileSync(specFile, 'utf8')) as { i18n: { maxTier: number } };
    spec.i18n.maxTier = 1;
    writeFileSync(specFile, JSON.stringify(spec));
    ownInstall(root, 'workers/api', SET_PACKAGES.map(([, pkg]) => pkg), WEB_LANGUAGES, { [DATE]: '7.5.2' });
    expect(lines(runPreflight(root, 'sync')).filter((line) => line.startsWith('workers/api/'))).toEqual([
      `workers/api/package.json ${DATE}: installed 7.5.2; sync writes api's date data from this install, which needs ${DATE_FLOOR} or later. | use intl-datetimeformat ${DATE_FLOOR} or later: install ${DATE} ^${DATE_FLOOR} there.`,
    ]);
  });

  it('an i18n whose writeFormatData does not take `from` is refused by name, before sync passes it', () => {
    const product = readProduct(copyFixture('web-only'));
    const sets = resolveSpec(product, 'development').sets;
    const refusal = (entry: Readonly<Record<string, unknown>>): string[] =>
      lines(versionProblems(product, sets, undefined, entry)).filter((line) => line.includes('or later; installed'));
    expect(refusal({ ...i18nBuild, WRITE_FORMAT_DATA_TAKES_FROM: undefined })).toEqual([
      `package.json @galanov-and-co/i18n: gco-i18n needs @galanov-and-co/i18n 3.3.0 or later; installed ${RUNTIME.version}. | install @galanov-and-co/i18n ^3.3.0 there: pnpm update -r @galanov-and-co/i18n, then pnpm dedupe.`,
    ]);
    expect(refusal(i18nBuild)).toEqual([]);
  });

  it('a pnpm install, whose packages are links into its store, is the component’s own under NODE_PRESERVE_SYMLINKS', () => {
    // This package's own install is such a layout: node_modules/@formatjs/* link into node_modules/.pnpm. The child
    // runs the built resolveFrom under the flag; i18n's entries are stubbed, since their own imports do not resolve
    // through links there.
    const tool = path.join(import.meta.dirname, '..');
    const stub = 'export const MOBILE_DATA_PACKAGES = []; export const browserFormatDataSets = () => []; export const formatDataSets = () => [];';
    const hooks = `import { registerHooks } from 'node:module';
registerHooks({ resolve: (specifier, context, next) => specifier.startsWith('@galanov-and-co/i18n/')
  ? { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true }
  : next(specifier, context) });`;
    const formatjs = pathToFileURL(path.join(tool, 'dist', 'formatjs.js')).href;
    const script = `const { resolveFrom } = await import(${JSON.stringify(formatjs)});
process.stdout.write(resolveFrom(${JSON.stringify(tool)})('@formatjs/intl-numberformat'));`;
    const result = spawnSync(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(hooks)}`, '--input-type=module', '-e', script],
      { encoding: 'utf8', env: { ...process.env, NODE_PRESERVE_SYMLINKS: '1' } },
    );
    expect(result).toMatchObject({ status: 0, stderr: '' });
    expect(result.stdout).toBe(cliRequire.resolve('@formatjs/intl-numberformat'));
  });

  it('a mobile app’s locale-data are checked in its own install, not the tool’s', () => {
    const root = copyFixture('web-mobile-worker');
    const pkgs = [...new Set(MOBILE_DATA_PACKAGES.map(([pkg]) => pkg))];
    const product = readProduct(root);
    const sets = resolveSpec(product, 'development').sets;
    const shipped = sets?.components['app']?.shipped ?? [];
    // Every file the app needs, but intl-listformat's en.js.
    ownInstall(root, 'mobile/app', pkgs, [...new Set(shipped.flatMap((tag) => [tag, tag.split('-')[0] as string]))].filter((tag) => tag !== 'en'));
    for (const pkg of pkgs.filter((p) => p !== '@formatjs/intl-listformat')) {
      const real = path.dirname(cliRequire.resolve(pkg));
      cpSync(path.join(real, 'locale-data', 'en.js'), path.join(root, 'mobile/app/node_modules', pkg, 'locale-data', 'en.js'));
    }
    const problems = versionProblems(product, sets).filter((p) => p.key === 'components.app.i18n' && p.language === 'en');
    expect(lines(problems)).toEqual([
      '.gco.spec.json components.app.i18n: app (mobile) ships en, but the FormatJS app installs has no locale-data file for it in @formatjs/intl-listformat. | install a FormatJS release that has en\'s data in mobile/app, or stop app shipping en.',
    ]);
  });
});
