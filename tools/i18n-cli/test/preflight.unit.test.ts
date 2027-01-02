import { dropFormatData, getDateTimeFormat, registerFormatData, toLocaleTag } from '@galanov-and-co/i18n';
import type { FormatJsClass } from '@galanov-and-co/i18n';
import { browserFormatDataSets, carriedPayload, writeFormatData } from '@galanov-and-co/i18n/build';
import { formatDataSets, LANGUAGES, PSEUDO_LOCALES, resolveFormatLocale } from '@galanov-and-co/i18n/registry';
import type * as NodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { resolveSpec } from '../src/preflight/spec.js';
import { carriedRefusal, DATA_PACKAGES, readsCatalogsOf, RUNTIME, TOOL, versionProblems, WRITTEN } from '../src/preflight/versions.js';
import { formatReport } from '../src/problem.js';
import { LOCK_FILE, readProduct, SPEC_FILE } from '../src/product.js';
import { dateData, missingData } from '../src/sync/mobile.js';
import { copyFixture, install, lines, omitAllBut, read, readJson, runPreflight, recoveryLine, runSync, syncEditAdvice, translatedFixture, write, writeJson } from './helpers.js';

describe('preflight', () => {
  it('passes a synced, translated product', () => {
    expect(runPreflight(translatedFixture('web-mobile-worker'))).toEqual([]);
  });

  it('reports a hand-edited sync output and a missing brief at once, with the merge recovery line, and nothing is changed', () => {
    const root = translatedFixture('web-mobile-worker');
    const locales = 'mobile/app/src/utils/i18n/locales.ts';
    write(root, locales, `${read(root, locales)}export const EXTRA = 1;\n`);
    rmSync(path.join(root, 'i18n/brief.md'));
    expect(formatReport(runPreflight(root), 'nothing was changed')).toBe(
      [
        'i18n: 2 problems, nothing was changed',
        '',
        '  mobile/app/src/utils/i18n/locales.ts',
        '    edited by hand; sync owns this file.',
        `    fix: ${syncEditAdvice(locales)}`,
        '',
        '  i18n/brief.md',
        '    missing.',
        '    fix: write the product brief.',
        '',
        `  ${LOCK_FILE}`,
        `    ${recoveryLine(root).slice(`${LOCK_FILE}: `.length).replace(' | ', '\n    fix: ')}`,
        '',
      ].join('\n'),
    );
  });

  it('Versions: refuses a tool or i18n the product did not install', () => {
    const root = translatedFixture('web-only');
    const pkg = (dir: string, name: string, version: string): void => {
      mkdirSync(path.join(root, dir, 'node_modules', name), { recursive: true });
      writeFileSync(path.join(root, dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
    };
    pkg('.', TOOL.name, '9.9.9');
    pkg('website', RUNTIME.name, '0.0.1');
    pkg('.', RUNTIME.name, RUNTIME.version);
    expect(lines(runPreflight(root))).toEqual([
      `package.json @galanov-and-co/i18n-cli: this is gco-i18n ${TOOL.version}; the product resolves 9.9.9. | run the product's own tool: pnpm install, then pnpm exec gco-i18n.`,
      `website/package.json @galanov-and-co/i18n: installed 0.0.1; gco-i18n ${TOOL.version} compiles for ${RUNTIME.version}. | install @galanov-and-co/i18n ^${RUNTIME.version} there, or the gco-i18n release built on 0.0.1.`,
    ]);
  });

  it('Versions: reads the tool and i18n a nested product resolves from its workspace, as Node does', () => {
    // A product in an npm or yarn workspace: the tool and i18n hoisted two levels above its root.
    const top = translatedFixture('web-only');
    const nested = path.join(top, 'products', 'web');
    mkdirSync(nested, { recursive: true });
    for (const name of [SPEC_FILE, 'i18n', 'website']) renameSync(path.join(top, name), path.join(nested, name));
    // Control: the tool and i18n this tool is built with pass.
    install(top, '.', TOOL.name, TOOL.version);
    install(top, '.', RUNTIME.name, RUNTIME.version);
    expect(runPreflight(nested)).toEqual([]);
    // The component loads the hoisted i18n, and the product resolves the hoisted tool: both refused where they are.
    install(top, '.', TOOL.name, '9.9.9');
    install(top, '.', RUNTIME.name, '0.0.1');
    expect(lines(runPreflight(nested))).toEqual([
      `../../package.json @galanov-and-co/i18n-cli: this is gco-i18n ${TOOL.version}; the product resolves 9.9.9. | run the product's own tool: pnpm install, then pnpm exec gco-i18n.`,
      `../../package.json @galanov-and-co/i18n: installed 0.0.1; gco-i18n ${TOOL.version} compiles for ${RUNTIME.version}. | install @galanov-and-co/i18n ^${RUNTIME.version} there, or the gco-i18n release built on 0.0.1.`,
    ]);
    // An old i18n above the product that no component loads is not the product's: the component links its own.
    install(nested, 'website', RUNTIME.name, RUNTIME.version);
    install(top, '.', TOOL.name, TOOL.version);
    expect(runPreflight(nested)).toEqual([]);
    // One at the product root itself is the product's, though the component loads its own.
    install(nested, '.', RUNTIME.name, '0.0.1');
    expect(runPreflight(nested).map((p) => `${p.file} ${p.key}`)).toEqual([`package.json ${RUNTIME.name}`]);
  });

  it('Versions: refuses an i18n at the product root once, though the component resolves it too', () => {
    const root = translatedFixture('web-only');
    install(root, '.', RUNTIME.name, '0.0.1');
    expect(runPreflight(root).map((p) => `${p.file} ${p.key}`)).toEqual([`package.json ${RUNTIME.name}`]);
  });

  it('Versions: reads no i18n for a component whose path leaves the product, which the Spec row refuses', () => {
    const top = translatedFixture('web-only');
    const nested = path.join(top, 'products', 'web');
    mkdirSync(nested, { recursive: true });
    for (const name of [SPEC_FILE, 'i18n', 'website']) renameSync(path.join(top, name), path.join(nested, name));
    install(top, path.join('products', 'outside'), RUNTIME.name, '0.0.1');
    const spec = readJson<{ components: Record<string, unknown>[] }>(nested, SPEC_FILE);
    (spec.components[0]!)['path'] = '../outside';
    writeJson(nested, SPEC_FILE, spec);
    expect(runPreflight(nested).map((p) => `${p.file} ${p.key}`)).toEqual([`${SPEC_FILE} components.web.path`]);
  });

  it('Versions: accepts an installed i18n of the same major and a newer minor or patch; refuses an older minor or another major', () => {
    const [major, minor] = RUNTIME.version.split('.').map(Number) as [number, number];
    const compatible = [RUNTIME.version, `${major}.${minor}.99`, `${major}.${minor + 1}.0`];
    // The next major is refused whatever its minor: one at this minor, which the minor rule alone would accept.
    const incompatible = [`${major + 1}.0.0`, `${major + 1}.${minor}.0`, ...(minor > 0 ? [`${major}.${minor - 1}.0`] : [])];
    for (const version of [...compatible, ...incompatible]) {
      const root = translatedFixture('web-only');
      mkdirSync(path.join(root, 'website/node_modules', RUNTIME.name), { recursive: true });
      writeFileSync(path.join(root, 'website/node_modules', RUNTIME.name, 'package.json'), JSON.stringify({ name: RUNTIME.name, version }));
      const refused = runPreflight(root).map((p) => p.key);
      expect({ version, refused }).toEqual({ version, refused: incompatible.includes(version) ? [RUNTIME.name] : [] });
    }
    expect(incompatible.length).toBe(minor > 0 ? 3 : 2);
    expect(readsCatalogsOf('0.3.1', '0.3.0')).toBe(true);
    expect(readsCatalogsOf('0.4.0', '0.3.0')).toBe(false);
    // Whatever version the package is at: an older minor of the same major is refused, a newer one read.
    expect(readsCatalogsOf('3.0.0', '3.1.0')).toBe(false);
    expect(readsCatalogsOf('3.1.0', '3.0.0')).toBe(true);
  });

  it('Versions: refuses a FormatJS install older than the data a component loads, naming the components and languages', () => {
    const DATE = '@formatjs/intl-datetimeformat';
    const NUMBER = '@formatjs/intl-numberformat';
    const writer = (pkg: string): string => WRITTEN.find((w) => w.pkg === pkg)!.version;
    // At tier 3 the web page and the Worker get date and number data for many languages, haw (tier 3) and ps among
    // them; the app narrows to tier 0 and adds `app`. An install is `dir` for the date package, `number:dir` for number.
    const product = (
      app: readonly string[],
      installs: Readonly<Record<string, string>>,
      options: { appPath?: string; tier?: number; omit?: readonly string[]; web?: readonly string[] } = {},
    ): string => {
      const root = copyFixture('web-mobile-worker');
      const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
      spec.i18n['maxTier'] = options.tier ?? 3;
      const narrow = (add: readonly string[]): Record<string, unknown> => (add.length > 0 ? { maxTier: 0, add: [...add] } : { maxTier: 0 });
      const mobile = spec.components.find((c) => c['type'] === 'mobile')!;
      mobile['i18n'] = narrow(app);
      if (options.web !== undefined) (spec.components.find((c) => c['type'] === 'website')!)['i18n'] = narrow(options.web);
      if (options.omit !== undefined) spec.i18n['omit'] = [...options.omit];
      if (options.appPath !== undefined) {
        mobile['path'] = options.appPath;
        mkdirSync(path.join(root, options.appPath), { recursive: true });
      }
      writeJson(root, '.gco.spec.json', spec);
      for (const [at, version] of Object.entries(installs)) {
        const [pkg, dir] = at.startsWith('number:') ? [NUMBER, at.slice('number:'.length)] : [DATE, at];
        mkdirSync(path.join(root, dir, 'node_modules', pkg), { recursive: true });
        writeFileSync(path.join(root, dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
      }
      return root;
    };
    const HAW = "haw's date data throws when it is registered";
    const PS = "ps's date data defaults to the Persian calendar, which those releases cannot format";
    const loads = (names: string, set: string, pkg: string): string => `${names} the ${set} data sync writes with ${writer(pkg)}, which an older release may reject`;
    // The floor is the newest a clause needs: the writer's release where a component loads the data sync writes, else
    // the 7.8.0 haw and ps need.
    const refusal = (file: string, version: string, clauses: string, pkg = DATE, floor = clauses.includes('data sync writes with') ? writer(pkg) : '7.8.0'): string =>
      `${file} ${pkg}: installed ${version}; ${clauses}. | use ${pkg.slice(10)} ${floor} or later: install ${pkg} ^${floor} there.`;
    const apps = (languages: string, reasons: string): string => `${languages} cannot format dates below 7.8.0: ${reasons}`;
    // Each component type, on its own install: web and Worker for the data sync wrote them, the app for haw and ps.
    const own = { website: '7.5.2', 'mobile/app': '7.5.2', 'workers/api': '7.5.2' };
    expect(lines(runPreflight(product(['haw', 'ps'], own), 'sync'))).toEqual([
      refusal('website/package.json', '7.5.2', loads('web loads', 'date', DATE)),
      refusal('mobile/app/package.json', '7.5.2', apps('haw and ps', `${HAW}; ${PS}`)),
      refusal('workers/api/package.json', '7.5.2', loads('api loads', 'date', DATE)),
    ]);
    expect(lines(runPreflight(product([], { 'workers/api': '7.7.9' }), 'sync'))).toEqual([
      refusal('workers/api/package.json', '7.7.9', loads('api loads', 'date', DATE)),
    ]);
    // Control: a Worker on the release that wrote its data passes.
    expect(runPreflight(product([], { 'workers/api': writer(DATE) }), 'sync')).toEqual([]);
    // Number data, on the web page's own install: refused below the writer, accepted at it.
    expect(lines(runPreflight(product([], { 'number:website': '9.3.14' }), 'sync'))).toEqual([
      refusal('website/package.json', '9.3.14', loads('web loads', 'number', NUMBER), NUMBER, writer(NUMBER)),
    ]);
    expect(runPreflight(product([], { 'number:website': writer(NUMBER) }), 'sync')).toEqual([]);
    // A patch below the writer is older: 9.4.0 rejects 9.4.3's number data.
    expect(lines(runPreflight(product([], { 'number:website': '9.4.0' }), 'sync'))).toEqual([
      refusal('website/package.json', '9.4.0', loads('web loads', 'number', NUMBER), NUMBER, writer(NUMBER)),
    ]);
    // af's number data reaches only the browser modules (the Worker files carry none: workerd claims af and prints
    // CLDR's numbers), and the web page is refused.
    expect(lines(runPreflight(product([], { 'number:website': '9.3.14' }, { web: ['af'] }), 'sync'))).toEqual([
      refusal('website/package.json', '9.3.14', loads('web loads', 'number', NUMBER), NUMBER, writer(NUMBER)),
    ]);
    // Control: a Worker loads no browser module. At tier 2 without the languages whose Worker files carry number data,
    // af's number data is browser-only, so the Worker's old number install is left alone.
    const workerNumber = LANGUAGES.filter((l) => l.tier <= 2 && formatDataSets(l.code, 'workerd').includes('number')).map((l) => l.code);
    expect(workerNumber.length).toBeGreaterThan(0);
    expect(formatDataSets('af', 'workerd')).not.toContain('number');
    expect(browserFormatDataSets('af')).toContain('number');
    expect(runPreflight(product([], { 'number:workers/api': '9.3.14' }, { tier: 2, omit: workerNumber, web: [] }), 'sync')).toEqual([]);
    // Both packages old on one install: one refusal each.
    expect(lines(runPreflight(product([], { website: '7.5.2', 'number:website': '9.3.14' }), 'sync'))).toEqual([
      refusal('website/package.json', '7.5.2', loads('web loads', 'date', DATE)),
      refusal('website/package.json', '9.3.14', loads('web loads', 'number', NUMBER), NUMBER, writer(NUMBER)),
    ]);
    // Hoisted to the root, which every component resolves: one refusal, naming every component and language.
    expect(lines(runPreflight(product(['ps'], { '.': '7.7.9' }), 'sync'))).toEqual([
      refusal('package.json', '7.7.9', `${loads('web and api load', 'date', DATE)}; ${apps('ps', PS)}`),
    ]);
    // Split: the web page adds haw and the app adds ps on the shared root; the Worker's own current install passes.
    expect(lines(runPreflight(product(['ps'], { '.': '7.5.2', 'workers/api': writer(DATE) }, { web: ['haw'] }), 'sync'))).toEqual([
      refusal('package.json', '7.5.2', `${loads('web loads', 'date', DATE)}; ${apps('ps', PS)}`),
    ]);
    // Every directory between the app and the root is searched, as Node and Metro resolve: here `apps/`.
    expect(lines(runPreflight(product(['haw', 'ps'], { apps: '7.5.2' }, { appPath: 'apps/mobile' }), 'sync'))).toEqual([
      refusal('apps/package.json', '7.5.2', apps('haw and ps', `${HAW}; ${PS}`)),
    ]);
    // The nearest install wins: the app's own over `apps/`'s, and over the root's.
    expect(runPreflight(product(['haw', 'ps'], { 'apps/mobile': '7.8.0', apps: '7.5.2' }, { appPath: 'apps/mobile' }), 'sync')).toEqual([]);
    const current = { website: writer(DATE), 'mobile/app': '7.8.0', 'workers/api': writer(DATE) };
    expect(runPreflight(product(['haw', 'ps'], { ...current, '.': '7.5.2' }), 'sync')).toEqual([]);
    expect(runPreflight(product(['haw'], { 'mobile/app': '7.10.0' }), 'sync')).toEqual([]);
    // An older major is below 7.8.0 whatever its minor.
    expect(lines(runPreflight(product(['haw'], { 'mobile/app': '6.9.0' }), 'sync'))).toEqual([
      refusal('mobile/app/package.json', '6.9.0', apps('haw', HAW)),
    ]);
    // Control: at tier 0 the Worker gets no FormatJS data and the app ships neither haw nor ps, so 7.5.2 and 9.3.14
    // pass there. The web page's ar-XB page bundles ar's date and list data, so only its date install is refused.
    const old = { ...own, '.': '7.5.2', 'number:website': '9.3.14', 'number:workers/api': '9.3.14' };
    expect(lines(runPreflight(product([], old, { tier: 0 }), 'sync'))).toEqual([
      refusal('website/package.json', '7.5.2', loads('web loads', 'date', DATE)),
    ]);
    expect(browserFormatDataSets('ar-XB')).toEqual(['date', 'list']);
  });

  // Writes format data for all 193 tags: ~0.7 s locally, but 31.5 s on a loaded runner against the 30 s default (gco-devkit#1845).
  it("Versions: a browser module imports exactly the packages of i18n's browserFormatDataSets, for every tag", () => {
    const tags = [...LANGUAGES.map((l) => l.code), ...PSEUDO_LOCALES.map((p) => p.code)];
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-browser-'));
    try {
      writeFormatData(tags, 'browser', dir);
      const disagree = tags.flatMap((tag) => {
        const module = readFileSync(path.join(dir, `${tag}.js`), 'utf8');
        return WRITTEN.filter(({ set, pkg }) => module.includes(`from '${pkg}'`) !== browserFormatDataSets(tag).includes(set)).map(({ set }) => `${tag} ${set}`);
      });
      expect(tags.length).toBe(193);
      expect(disagree).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it('Versions: a mobile app shipping kmr syncs, its Intl loader reading ku’s data as web and Worker do (gco-devkit#652)', () => {
    // kmr (tier 2) has no locale-data file of its own; its canonical alias ku has. Every tag finds a date file.
    const tags = [...LANGUAGES.map((l) => l.code), ...PSEUDO_LOCALES.map((p) => p.code)];
    expect(tags.filter((tag) => dateData(tag) === undefined)).toEqual([]);
    expect(dateData('kmr')).toBe('@formatjs/intl-datetimeformat/locale-data/ku.js');
    const root = copyFixture('web-mobile-worker');
    const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
    spec.i18n['maxTier'] = 2;
    // kmr is the one tier-1 or tier-2 language the product set keeps, so sync stays fast.
    spec.i18n['omit'] = [...(spec.i18n['omit'] as string[]), ...omitAllBut(2, 'kmr')];
    const app = spec.components.find((c) => c['type'] === 'mobile')!;
    app['i18n'] = { maxTier: 0, add: ['kmr'] };
    writeJson(root, '.gco.spec.json', spec);
    expect(runPreflight(root, 'sync')).toEqual([]);
    runSync(root);
    const intl = read(root, 'mobile/app/src/utils/i18n/intl-data.ts');
    const loader = intl.slice(intl.indexOf("case 'kmr':")).split('return;')[0] ?? '';
    expect(loader.match(/require\(/g)).toHaveLength(5);
    for (const pkg of ['intl-pluralrules', 'intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat']) {
      expect(loader).toContain(`require('@formatjs/${pkg}/locale-data/ku.js');`);
    }
  });

  it('Versions: no FormatJS file is missing for the 12 that format as their format_locale or the four with carried data', () => {
    const moved = ['ht', 'ny', 'dv', 'iu', 'ss', 've', 'nr', 'mni-Mtei', 'kaa-Latn', 'ltg', 'myv', 'skr', 'gn', 'pap', 'ts', 'tpi'];
    expect(Object.fromEntries(moved.map((tag) => [tag, missingData(tag)]))).toEqual(Object.fromEntries(moved.map((tag) => [tag, []])));
  });

  it('Versions: a mobile app shipping pap syncs, its Intl loader requiring the carried files by their package ids', () => {
    // pap has no locale-data file in the FormatJS majors on CLDR 49 but its plural rules; @galanov-and-co/i18n carries the rest.
    expect(dateData('pap')).toBe('@galanov-and-co/i18n/formatjs-data/intl-datetimeformat/pap.js');
    expect(missingData('pap')).toEqual([]);
    const root = copyFixture('web-mobile-worker');
    const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
    spec.i18n['maxTier'] = 2;
    spec.i18n['omit'] = [...(spec.i18n['omit'] as string[]), ...omitAllBut(2, 'pap')];
    spec.components.find((c) => c['type'] === 'mobile')!['i18n'] = { maxTier: 0, add: ['pap'] };
    writeJson(root, '.gco.spec.json', spec);
    expect(runPreflight(root, 'sync')).toEqual([]);
    runSync(root);
    const intl = read(root, 'mobile/app/src/utils/i18n/intl-data.ts');
    const loader = intl.slice(intl.indexOf("case 'pap':")).split('return;')[0] ?? '';
    expect(loader.match(/require\(/g)).toHaveLength(5);
    expect(loader).toContain("require('@formatjs/intl-pluralrules/locale-data/pap.js');");
    for (const pkg of ['intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat']) {
      expect(loader).toContain(`require('@galanov-and-co/i18n/formatjs-data/${pkg}/pap.js');`);
    }
  });

  it('Versions: refuses a web page or Worker that gets a FormatJS package’s data without installing it', () => {
    // web-only at tier 0: the page ships ar-XB outside production, which bundles ar's date and list data.
    const root = copyFixture('web-only', { formatJs: false });
    const missing = (pkg: string, set: string, version: string): string =>
      `website/package.json ${pkg}: not installed; web loads the ${set} data sync writes for ar-XB, which needs ${pkg}. | install ${pkg} ^${version} there.`;
    const version = (pkg: string): string => DATA_PACKAGES.find((d) => d.pkg === pkg)!.version;
    const DATE = '@formatjs/intl-datetimeformat';
    const LIST = '@formatjs/intl-listformat';
    expect(lines(runPreflight(root, 'sync'))).toEqual([missing(DATE, 'date', version(DATE)), missing(LIST, 'list', version(LIST))]);
    expect(() => runSync(root)).toThrow(/not installed/);
    // One of the two installed: the other is still refused.
    install(root, 'website', DATE, version(DATE));
    expect(lines(runPreflight(root, 'sync'))).toEqual([missing(LIST, 'list', version(LIST))]);
    // Control: the two packages installed in the component (number and relative time it gets no data for) pass.
    install(root, 'website', LIST, version(LIST));
    expect(runPreflight(root, 'sync')).toEqual([]);
    // A product nested in a workspace resolves the workspace's hoisted install, as Node does: no refusal; and an old
    // hoisted release is refused at its own package.json, above the product root.
    const top = copyFixture('web-only');
    const nested = path.join(top, 'products', 'web');
    mkdirSync(nested, { recursive: true });
    for (const name of [SPEC_FILE, 'i18n', 'website']) renameSync(path.join(top, name), path.join(nested, name));
    expect(runPreflight(nested, 'sync')).toEqual([]);
    install(top, '.', DATE, '7.5.2');
    expect(runPreflight(nested, 'sync').map((p) => `${p.file} ${p.key}`)).toEqual([`../../package.json ${DATE}`]);
    // A Worker at tier 3 gets all four sets' data, and is refused each package it lacks.
    const worker = copyFixture('web-mobile-worker', { formatJs: false });
    const spec = readJson<{ i18n: Record<string, unknown> }>(worker, '.gco.spec.json');
    spec.i18n['maxTier'] = 3;
    writeJson(worker, '.gco.spec.json', spec);
    const refused = runPreflight(worker, 'sync').filter((p) => p.file === 'workers/api/package.json').map((p) => p.key);
    expect(refused).toEqual(DATA_PACKAGES.map((d) => d.pkg));
  });

  it('Versions: accepts a FormatJS package a web page or Worker declares before it is installed, as create-gco-app syncs before installing', () => {
    const DATE = '@formatjs/intl-datetimeformat';
    const writer = DATA_PACKAGES.find((d) => d.pkg === DATE)!.version;
    const deps = (field: string, pkgs: readonly string[]): Record<string, unknown> => ({
      name: 'component',
      [field]: Object.fromEntries(pkgs.map((pkg) => [pkg, 'catalog:'])),
    });
    // Web page: web-only at tier 0 gets date and list data for ar-XB. Worker: web-mobile-worker at tier 3 gets all four
    // for haw, the one tier-1 to tier-3 language its product set keeps, so sync stays fast.
    const cases = [
      { label: 'web page', fixture: 'web-only', component: 'website', tier: undefined, pkgs: [DATE, '@formatjs/intl-listformat'] },
      { label: 'Worker', fixture: 'web-mobile-worker', component: 'workers/api', tier: 3, pkgs: DATA_PACKAGES.map((d) => d.pkg) },
    ];
    for (const { label, fixture, component, tier, pkgs } of cases) {
      const product = (json?: Record<string, unknown>): string => {
        const root = copyFixture(fixture, { formatJs: false });
        if (tier !== undefined) {
          const spec = readJson<{ i18n: Record<string, unknown> }>(root, '.gco.spec.json');
          spec.i18n['maxTier'] = tier;
          spec.i18n['omit'] = [...(spec.i18n['omit'] as string[]), ...omitAllBut(tier, 'haw')];
          writeJson(root, '.gco.spec.json', spec);
        }
        if (json !== undefined) writeJson(root, `${component}/package.json`, json);
        return root;
      };
      const refused = (root: string): string[] =>
        runPreflight(root, 'sync').filter((p) => p.file === `${component}/package.json`).map((p) => `${p.key}: ${p.problem.split(';')[0]!}`);
      const notInstalled = pkgs.map((pkg) => `${pkg}: not installed`);
      // Declared in dependencies or devDependencies, nothing installed: the install provides them, so nothing is refused.
      const declared = product(deps('dependencies', pkgs));
      expect(refused(declared), label).toEqual([]);
      expect(refused(product(deps('devDependencies', pkgs))), label).toEqual([]);
      // And sync runs, as in a scaffold not yet installed, once every web page and Worker in it declares its packages.
      if (fixture === 'web-mobile-worker') writeJson(declared, 'website/package.json', deps('dependencies', DATA_PACKAGES.map((d) => d.pkg)));
      expect(() => runSync(declared), label).not.toThrow();
      // Neither declared nor installed: refused, with no package.json, with one that declares nothing, and with a
      // declaration only in peerDependencies, which an install does not provide.
      expect(refused(product()), label).toEqual(notInstalled);
      expect(refused(product({ name: 'component' })), label).toEqual(notInstalled);
      expect(refused(product(deps('peerDependencies', pkgs))), label).toEqual(notInstalled);
      // A declaration counts only in the component's own package.json: one in the product root's alone is refused.
      const atRoot = product();
      writeJson(atRoot, 'package.json', deps('dependencies', pkgs));
      expect(refused(atRoot), label).toEqual(notInstalled);
      // A byte-order mark is read past, as Node reads a package.json.
      const bom = product();
      writeFileSync(path.join(bom, component, 'package.json'), `\uFEFF${JSON.stringify(deps('dependencies', pkgs))}`);
      expect(refused(bom), label).toEqual([]);
      // A package.json that is not a readable JSON object is refused once, naming the file and asking for a repair.
      const unreadable = (root: string): string[] =>
        runPreflight(root, 'sync').filter((p) => p.file === `${component}/package.json`).map((p) => `${p.key ?? '-'}: ${p.problem} | ${p.fix}`);
      const repair = (why: string): string =>
        `-: ${why}; gco-i18n reads it for the FormatJS packages ${component === 'website' ? 'web' : 'api'} declares. | repair ${component}/package.json so it is a JSON object, then run gco-i18n again.`;
      const comma = product();
      writeFileSync(path.join(comma, component, 'package.json'), `{ "dependencies": { "${DATE}": "catalog:", } }`);
      expect(unreadable(comma), label).toEqual([repair('is not valid JSON')]);
      const nil = product();
      writeFileSync(path.join(nil, component, 'package.json'), 'null');
      expect(unreadable(nil), label).toEqual([repair('is not a JSON object')]);
      const array = product();
      writeFileSync(path.join(array, component, 'package.json'), '[]');
      expect(unreadable(array), label).toEqual([repair('is not a JSON object')]);
      // A dangling symlink is no package.json: nothing is declared, so each package is refused as not installed.
      const dangling = product();
      symlinkSync(path.join(dangling, 'nowhere.json'), path.join(dangling, component, 'package.json'));
      expect(refused(dangling), label).toEqual(notInstalled);
      const folder = product();
      mkdirSync(path.join(folder, component, 'package.json'));
      expect(unreadable(folder), label).toEqual([repair('cannot be read (EISDIR)')]);
      // One declared, the rest not: only the rest are refused, with the same message and fix as before.
      const partial = product(deps('dependencies', [DATE]));
      const rest = runPreflight(partial, 'sync').filter((p) => p.file === `${component}/package.json`);
      expect(rest.map((p) => p.key), label).toEqual(pkgs.filter((pkg) => pkg !== DATE));
      for (const p of rest) expect(p.fix, label).toMatch(new RegExp(`^install ${p.key} \\^[\\d.]+ there\\.$`));
      // Declared and installed below the writer's release: still refused as old.
      const old = product(deps('dependencies', pkgs));
      install(old, component, DATE, '7.5.2');
      expect(refused(old), label).toEqual([`${DATE}: installed 7.5.2`]);
      // Control: declared and installed at the writer's release passes.
      const current = product(deps('dependencies', pkgs));
      install(current, component, DATE, writer);
      expect(refused(current), label).toEqual([]);
    }
  });

  it('Versions: refuses a mobile app a language the tool’s FormatJS has no locale-data file for, plural rules of a plurals: other language exempt', () => {
    // A fixture FormatJS install: every package with en.js, intl-listformat without it; nothing for ba.
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-formatjs-'));
    try {
      const PKGS = ['intl-pluralrules', 'intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat'];
      for (const pkg of PKGS) {
        const at = path.join(dir, 'node_modules', '@formatjs', pkg);
        mkdirSync(path.join(at, 'locale-data'), { recursive: true });
        writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: `@formatjs/${pkg}`, version: '0.0.0' }));
        if (pkg !== 'intl-listformat') writeFileSync(path.join(at, 'locale-data', 'en.js'), '');
        // ba is plurals: other, so FormatJS has no pluralrules file for it; give it every other package's.
        if (pkg !== 'intl-pluralrules') writeFileSync(path.join(at, 'locale-data', 'ba.js'), '');
        // mi is plurals: other too, but lacks its date and list files: only the plural rules are exempt.
        if (pkg === 'intl-numberformat' || pkg === 'intl-relativetimeformat') writeFileSync(path.join(at, 'locale-data', 'mi.js'), '');
      }
      // The fixture's files only: Node's own resolution would also search NODE_PATH, which reaches the workspace's.
      const resolve = (id: string): string => {
        const file = path.join(dir, 'node_modules', id);
        if (!existsSync(file)) throw new Error(`Cannot find module '${id}'`);
        return file;
      };
      expect(missingData('en', resolve)).toEqual(['@formatjs/intl-listformat']);
      expect(missingData('ba', resolve)).toEqual([]);
      expect(missingData('mi', resolve)).toEqual(['@formatjs/intl-datetimeformat', '@formatjs/intl-listformat']);
      // The tool's own install has every file: no shipped tag is refused (see the kmr test).
      expect(missingData('en')).toEqual([]);
      const root = copyFixture('web-mobile-worker');
      const product = readProduct(root);
      const sets = resolveSpec(product, 'development').sets;
      const problems = versionProblems(product, sets, resolve).filter((p) => p.key === 'components.app.i18n');
      expect(problems.map((p) => p.language)).toContain('en');
      expect(lines(problems.filter((p) => p.language === 'en'))).toEqual([
        ".gco.spec.json components.app.i18n: app (mobile) ships en, but gco-i18n's FormatJS has no locale-data file for it in @formatjs/intl-listformat. | install a gco-i18n whose FormatJS has en's data, or stop app shipping en.",
      ]);
      // Control: the tool's own install refuses nothing.
      expect(versionProblems(product, sets).filter((p) => p.key === 'components.app.i18n')).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('Versions: carried payloads', () => {
    // pap's data is one @galanov-and-co/i18n carries: the FormatJS majors on CLDR 49 ship none. Each
    // product is fresh, since Node caches a resolution per requiring directory.
    // The install the tool writes data from: the one i18n resolves, which in this workspace can be another release
    // than i18n-cli's own.
    const i18nRequire = createRequire(createRequire(import.meta.url).resolve('@galanov-and-co/i18n/build'));
    const real = (pkg: string): string => realpathSync(path.dirname(i18nRequire.resolve(`@formatjs/${pkg}`)));
    const date = real('intl-datetimeformat');
    const version = readJson<{ version: string }>(date, 'package.json').version;
    /**
     * The pap problems `problemsOf` gives for a product whose component at `at` installs the tool's own FormatJS, its
     * date package `dateInstall`'s.
     */
    const carried = (dateInstall: (dir: string) => void, at = 'mobile/app', problemsOf = versionProblems): string[] => {
      const root = copyFixture('web-mobile-worker');
      const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
      spec.i18n['maxTier'] = 2;
      spec.i18n['omit'] = [...(spec.i18n['omit'] as string[]), ...omitAllBut(2, 'pap')];
      spec.components.find((c) => c['type'] === 'mobile')!['i18n'] = { maxTier: 0, add: ['pap'] };
      writeJson(root, '.gco.spec.json', spec);
      const scope = path.join(root, at, 'node_modules/@formatjs');
      mkdirSync(scope, { recursive: true });
      for (const pkg of ['intl-numberformat', 'intl-relativetimeformat', 'intl-listformat']) symlinkSync(real(pkg), path.join(scope, pkg));
      dateInstall(path.join(scope, 'intl-datetimeformat'));
      const product = readProduct(root);
      return lines(problemsOf(product, resolveSpec(product, 'development').sets).filter((p) => p.language === 'pap'));
    };
    /** An intl-datetimeformat whose data has no month names, as a FormatJS that changed its date data's shape reads it. */
    const monthless = (dir: string): void => {
      mkdirSync(dir);
      writeJson(dir, 'package.json', { name: '@formatjs/intl-datetimeformat', version, type: 'module', exports: { '.': './index.js' } });
      write(
        dir,
        'index.js',
        [
          `import { DateTimeFormat as Real } from ${JSON.stringify(pathToFileURL(path.join(date, 'index.js')).href)};`,
          'export class DateTimeFormat extends Real {',
          '  static __addLocaleData(...entries) {',
          '    return Real.__addLocaleData(...entries.map((entry) => ({ ...entry, data: { ...entry.data, month: undefined } })));',
          '  }',
          '}',
          '',
        ].join('\n'),
      );
    };
    /** i18n's devDependency pins: the releases it tests its carried data on. */
    const pins = readJson<{ devDependencies: Record<string, string> }>(fileURLToPath(new URL('../../../packages/i18n/', import.meta.url)), 'package.json').devDependencies;
    /** The packages a web page and a mobile app shipping pap get data for, in the order the fix names them. */
    const WEB = ['intl-datetimeformat', 'intl-numberformat', 'intl-relativetimeformat', 'intl-listformat'];
    const MOBILE = ['intl-pluralrules', 'intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat'];
    const named = (pkgs: readonly string[], pinOf: (pkg: string) => string): string => {
      const items = pkgs.map((pkg) => `@formatjs/${pkg} ${pinOf(`@formatjs/${pkg}`)}`);
      return `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;
    };
    const refusal = (at: string, name: string, pinOf: (pkg: string) => string = (pkg) => pins[pkg]!): string =>
      `${at}/package.json @formatjs/intl-datetimeformat: ${name} ships pap, whose date data @galanov-and-co/i18n carries; the installed @formatjs/intl-datetimeformat ${version} cannot format it (Cannot read properties of undefined (reading 'long')). | install ${named(at === 'website' ? WEB : MOBILE, pinOf)} exactly there, or stop ${name} shipping pap.`;

    it('formats each carried payload a mobile app or a web page gets in its own FormatJS classes, and refuses one they cannot format, naming the exact release i18n tests it on', () => {
      expect(carried((dir) => symlinkSync(date, dir))).toEqual([]);
      // The fix names i18n's own devDependency pins with no caret: the refused install already satisfies ^8.2.0. It
      // names every package the component gets data for, so following it makes sync write from the component's install.
      expect(carried(monthless)).toEqual([refusal('mobile/app', 'app')]);
      // A web page loads the carried payload sync writes with its own install's classes, so it is held the same way.
      expect(carried((dir) => symlinkSync(date, dir), 'website')).toEqual([]);
      expect(carried(monthless, 'website')).toEqual([refusal('website', 'web')]);
    });

    it('names the release pinned in the installed i18n package.json, not the tool\'s own FormatJS install', async () => {
      // A published i18n whose devDependencies pin another release of intl-datetimeformat than the tool resolves.
      vi.resetModules();
      vi.doMock('node:fs', async (importOriginal) => {
        const fs = await importOriginal<typeof NodeFs>();
        const readFileSync = ((file: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => {
          const text = (fs.readFileSync as (...args: unknown[]) => string | Buffer)(file, ...rest);
          if (typeof file !== 'string' || path.basename(file) !== 'package.json') return text;
          const json = JSON.parse(String(text)) as { name?: string; devDependencies?: Record<string, string> };
          if (json.name !== '@galanov-and-co/i18n') return text;
          json.devDependencies = { ...json.devDependencies, '@formatjs/intl-datetimeformat': '8.9.7' };
          return JSON.stringify(json);
        }) as typeof fs.readFileSync;
        return { ...fs, default: { ...fs, readFileSync }, readFileSync };
      });
      try {
        const stubbed = (await import('../src/preflight/versions.js')).versionProblems;
        expect(carried(monthless, 'mobile/app', stubbed)).toEqual([
          refusal('mobile/app', 'app', (pkg) => (pkg === '@formatjs/intl-datetimeformat' ? '8.9.7' : pins[pkg]!)),
        ]);
      } finally {
        vi.doUnmock('node:fs');
        vi.resetModules();
      }
    });

    it('clears every refusal once the component installs exactly what the fix names, with i18n\'s pin below the tool\'s writer', async () => {
      // A consumer: i18n's devDependency pin (8.1.0 here) is older than the tool's resolved writer (its installed
      // release), and the component installs date, number and relativeTime but not list, so sync writes its data from
      // the tool's install.
      expect(DATA_PACKAGES.find((e) => e.pkg === '@formatjs/intl-datetimeformat')!.version).toBe(version);
      vi.resetModules();
      vi.doMock('node:fs', async (importOriginal) => {
        const fs = await importOriginal<typeof NodeFs>();
        const readFileSync = ((file: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => {
          const text = (fs.readFileSync as (...args: unknown[]) => string | Buffer)(file, ...rest);
          if (typeof file !== 'string' || path.basename(file) !== 'package.json') return text;
          const json = JSON.parse(String(text)) as { name?: string; devDependencies?: Record<string, string> };
          if (json.name !== '@galanov-and-co/i18n') return text;
          json.devDependencies = { ...json.devDependencies, '@formatjs/intl-datetimeformat': '8.1.0' };
          return JSON.stringify(json);
        }) as typeof fs.readFileSync;
        return { ...fs, default: { ...fs, readFileSync }, readFileSync };
      });
      try {
        const stubbed = (await import('../src/preflight/versions.js')).versionProblems;
        const pinOf = (pkg: string): string => (pkg === '@formatjs/intl-datetimeformat' ? '8.1.0' : pins[pkg]!);
        /**
         * An intl-datetimeformat whose package.json says `release`: the real classes, and a copy of the real locale-data
         * files `shipped` needs (a symlinked file would resolve outside this install).
         */
        const dateAt = (release: string, shipped: readonly string[]) => (dir: string): void => {
          mkdirSync(path.join(dir, 'locale-data'), { recursive: true });
          writeJson(dir, 'package.json', { ...readJson<Record<string, unknown>>(date, 'package.json'), version: release });
          write(dir, 'index.js', `export * from ${JSON.stringify(pathToFileURL(path.join(date, 'index.js')).href)};\n`);
          for (const id of shipped.map(dateData)) {
            const file = id?.startsWith('@formatjs/intl-datetimeformat/locale-data/') === true ? id.slice('@formatjs/intl-datetimeformat/'.length) : undefined;
            if (file !== undefined) writeFileSync(path.join(dir, file), readFileSync(path.join(date, file)));
          }
        };
        /** Every problem under `at`, or on component `name`'s spec, for a product whose component there installs `install`'s packages. */
        const probe = (at: string, name: string, install: (scope: string, shipped: readonly string[]) => void): string[] => {
          const root = copyFixture('web-mobile-worker');
          const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
          spec.i18n['maxTier'] = 2;
          spec.i18n['omit'] = [...(spec.i18n['omit'] as string[]), ...omitAllBut(2, 'pap')];
          spec.components.find((c) => c['type'] === 'mobile')!['i18n'] = { maxTier: 0, add: ['pap'] };
          writeJson(root, '.gco.spec.json', spec);
          const scope = path.join(root, at, 'node_modules/@formatjs');
          mkdirSync(scope, { recursive: true });
          // The component's own i18n, which a mobile app's Intl loader requires the carried files from.
          mkdirSync(path.join(root, at, 'node_modules/@galanov-and-co'));
          symlinkSync(fileURLToPath(new URL('../../../packages/i18n', import.meta.url)), path.join(root, at, 'node_modules/@galanov-and-co/i18n'));
          install(scope, resolveSpec(readProduct(root), 'development').sets!.components[name]!.shipped);
          const product = readProduct(root);
          const own = (p: { file: string; key?: string }): boolean => p.file.startsWith(`${at}/`) || p.key === `components.${name}.i18n`;
          return lines(stubbed(product, resolveSpec(product, 'development').sets).filter(own));
        };
        for (const [at, name] of [['website', 'web'], ['mobile/app', 'app']] as const) {
          // Step 1: a date install at the writer's release that cannot format pap's carried data, and no list install.
          const first = probe(at, name, (scope) => {
            for (const pkg of ['intl-numberformat', 'intl-relativetimeformat', ...(at === 'website' ? [] : ['intl-pluralrules'])]) {
              symlinkSync(real(pkg), path.join(scope, pkg));
            }
            monthless(path.join(scope, 'intl-datetimeformat'));
          });
          expect(first).toEqual([refusal(at, name, pinOf)]);
          // Step 2: install exactly the releases the fix names, and nothing else.
          const fix = /\| install (.+) exactly there, or stop /.exec(first[0]!)![1]!;
          const releases = fix.split(/, | and /).map((item) => item.split(' ') as [string, string]);
          const second = probe(at, name, (scope, shipped) => {
            for (const [pkg, release] of releases) {
              const bare = pkg.slice('@formatjs/'.length);
              if (bare === 'intl-datetimeformat') dateAt(release, shipped)(path.join(scope, bare));
              else {
                expect(readJson<{ version: string }>(real(bare), 'package.json').version).toBe(release);
                symlinkSync(real(bare), path.join(scope, bare));
              }
            }
          });
          expect(second).toEqual([]);
        }
      } finally {
        vi.doUnmock('node:fs');
        vi.resetModules();
      }
    });

    it('leaves no carried registration behind it', () => {
      // carriedRefusal loads the class the way Node does from `dir`; i18n's formatter routes pap's dates to it while
      // it is registered.
      const dir = path.dirname(fileURLToPath(import.meta.url));
      const { DateTimeFormat } = createRequire(path.join(dir, 'noop.js'))('@formatjs/intl-datetimeformat') as { DateTimeFormat: FormatJsClass };
      const payload = carriedPayload('date', resolveFormatLocale('pap', 'date'));
      expect(payload).toBeDefined();
      registerFormatData('pap', { date: payload! }, { date: DateTimeFormat });
      expect(getDateTimeFormat(toLocaleTag('pap'), { timeZone: 'UTC' })).toBeInstanceOf(DateTimeFormat);
      dropFormatData('pap');
      expect(carriedRefusal(dir, { tag: 'pap', set: 'date', pkg: '@formatjs/intl-datetimeformat', payload: payload! })).toBeUndefined();
      expect(getDateTimeFormat(toLocaleTag('pap'), { timeZone: 'UTC' })).not.toBeInstanceOf(DateTimeFormat);
    });
  });

  it('Spec: an unknown field, an unknown language, an excluded language in add and a widening component, at once', () => {
    const root = copyFixture('web-only');
    const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
    spec.i18n['colour'] = 'blue';
    spec.i18n['omit'] = ['xx'];
    (spec.components[0]!)['i18n'] = { maxTier: 2, add: ['aii'] };
    writeJson(root, '.gco.spec.json', spec);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json i18n.colour: unknown field. | correct it in .gco.spec.json.',
      '.gco.spec.json i18n.omit: "xx" is not a registry language. | correct it in .gco.spec.json.',
      ".gco.spec.json components.web.i18n.maxTier: 2 is above the product's 0; a component only narrows. | correct it in .gco.spec.json.",
      '.gco.spec.json components.web.i18n.add: "aii" is excluded from the registry; its reason is under `excluded` in registry/languages.yaml. | correct it in .gco.spec.json.',
    ]);
  });

  it('Spec: refuses a component of the retired frontend type, naming the line that fixes it', () => {
    const root = copyFixture('web-only');
    const spec = readJson<{ components: Record<string, unknown>[] }>(root, '.gco.spec.json');
    for (const c of spec.components) if (c['type'] === 'website') c['type'] = 'frontend';
    writeJson(root, '.gco.spec.json', spec);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json components.web.type: "frontend" is a type gco-i18n no longer reads. | write "type": "website" in .gco.spec.json; its "path" stays as it is.',
    ]);
  });

  it('Spec: refuses a component path that is absolute or outside the product root, without hanging the walk', () => {
    // At tier 3 the web page and the Worker ship haw and ps, so the Versions row walks up from each path.
    const product = (name: string, at: string, installs: Readonly<Record<string, string>> = {}): string => {
      const root = copyFixture('web-mobile-worker');
      const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
      spec.i18n['maxTier'] = 3;
      for (const c of spec.components) {
        if (c['type'] === 'mobile') c['i18n'] = { maxTier: 0, add: ['haw'] };
        if (c['name'] === name) c['path'] = at;
      }
      writeJson(root, '.gco.spec.json', spec);
      for (const [dir, version] of Object.entries(installs)) {
        const pkg = path.join(root, dir, 'node_modules', '@formatjs/intl-datetimeformat');
        mkdirSync(pkg, { recursive: true });
        writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@formatjs/intl-datetimeformat', version }));
      }
      return root;
    };
    expect(lines(runPreflight(product('web', '/website'), 'sync'))).toEqual([
      '.gco.spec.json components.web.path: "/website" is absolute; a component\'s path is relative to the product root. | correct it in .gco.spec.json.',
    ]);
    expect(lines(runPreflight(product('api', '../x'), 'sync'))).toEqual([
      '.gco.spec.json components.api.path: "../x" is outside the product root. | correct it in .gco.spec.json.',
    ]);
    expect(lines(runPreflight(product('api', '..'), 'sync'))).toEqual([
      '.gco.spec.json components.api.path: ".." is outside the product root. | correct it in .gco.spec.json.',
    ]);
    // A bad path beside a spec error: both are reported at once.
    const both = product('web', '/website');
    const spec = readJson<{ i18n: Record<string, unknown> }>(both, '.gco.spec.json');
    spec.i18n['colour'] = 'blue';
    writeJson(both, '.gco.spec.json', spec);
    expect(lines(runPreflight(both, 'sync'))).toEqual([
      '.gco.spec.json i18n.colour: unknown field. | correct it in .gco.spec.json.',
      '.gco.spec.json components.web.path: "/website" is absolute; a component\'s path is relative to the product root. | correct it in .gco.spec.json.',
    ]);
    // A path written with `./` and a trailing slash is inside the root, and the walk reads its install.
    const dotted = product('app', './mobile/app/', { 'mobile/app': '7.5.2' });
    expect(runPreflight(dotted, 'sync').map((p) => `${p.file} ${p.key}`)).toEqual([
      'mobile/app/package.json @formatjs/intl-datetimeformat',
    ]);
  });

  it('Spec: refuses the old shape and a missing spec', () => {
    const root = copyFixture('web-only');
    writeJson(root, '.gco.spec.json', { name: 'x', i18n: { defaultLocale: 'en', locales: ['en', 'fr'] } });
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json i18n: has no maxTier block; gco-i18n reads the registry shape, not a locales list. | replace i18n with { "defaultLocale": "en", "maxTier": <0-3> } (portfolio/rules/i18n.md).',
    ]);
    rmSync(path.join(root, '.gco.spec.json'));
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json: missing. | run gco-i18n in the product root, beside .gco.spec.json.',
    ]);
  });

  it('Catalogs: an unparsable catalog, an empty context, a message that does not compile, an empty brief and a broken lock', () => {
    const root = translatedFixture('web-only');
    write(root, 'i18n/fr.json', '{ "home.title": ');
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    (en['home.title']!)['context'] = ' ';
    (en['home.greeting']!)['message'] = 'Hello, {name';
    writeJson(root, 'i18n/en.json', en);
    write(root, 'i18n/brief.md', '\n');
    write(root, 'i18n/translate.lock', '{"version":1,"files":[]}');
    const found = lines(runPreflight(root));
    expect(found).toEqual([
      'i18n/en.json home.title: has no context. | write in "context" what the text is and where it appears (i18n/en.json).',
      expect.stringMatching(/^i18n\/en\.json home\.greeting: does not compile: .+\. \| correct it in i18n\/en\.json\.$/),
      'i18n/brief.md: empty. | write the product brief.',
      expect.stringMatching(/^i18n\/fr\.json: not valid JSON: .+ \| correct the JSON, or restore the file \(git checkout -- i18n\/fr\.json\)\.$/),
      'i18n/translate.lock: "files" must be an object | restore it (git checkout -- i18n/translate.lock).',
    ]);
  });

  it('Catalogs: a value that is no message is a named problem for every command, never a thrown error', () => {
    const value = 'is not a message: write a string, or an object with a "message" string.';
    const fix = 'correct it, or restore the file (git checkout -- i18n/fr.json).';
    const whole = 'correct the JSON, or restore the file (git checkout -- i18n/fr.json).';
    const cases: readonly (readonly [string, string, string[]])[] = [
      ['null', '{ "home.title": null }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['a number', '{ "home.title": 5 }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['a list', '{ "home.title": ["Accueil"] }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['an object with no message', '{ "home.title": { "manual": true } }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['an object whose message is no string', '{ "home.title": { "message": 5 } }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['an object whose message is a nested message', '{ "home.title": { "message": { "message": "Accueil" } } }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['true', '{ "home.title": true }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['false', '{ "home.title": false }', [`i18n/fr.json home.title: ${value} | ${fix}`]],
      ['two keys at once', '{ "home.title": null, "home.body": 5 }', [`i18n/fr.json home.title: ${value} | ${fix}`, `i18n/fr.json home.body: ${value} | ${fix}`]],
      ['a catalog that is JSON null', 'null', [`i18n/fr.json: must be a JSON object of messages | ${whole}`]],
      ['a catalog that is a list', '[]', [`i18n/fr.json: must be a JSON object of messages | ${whole}`]],
    ];
    for (const [label, content, expected] of cases) {
      const root = translatedFixture('web-only');
      write(root, 'i18n/fr.json', content);
      for (const command of ['sync', 'check', 'translate', 'doctor'] as const) {
        const problems = runPreflight(root, command);
        expect(lines(problems), `${label}, ${command}`).toEqual(expected);
        expect(problems.map((p) => p.language), `${label}, ${command}`).toEqual(expected.map(() => 'fr'));
      }
    }
    const root = translatedFixture('web-only');
    write(root, 'i18n/fr.json', '{ "home.title": ');
    expect(lines(runPreflight(root))[0]).toMatch(/^i18n\/fr\.json: not valid JSON: /);
  });

  it('Spec: an index outside the set is refused on a component, and clamped to the shipped set on the product', () => {
    const root = copyFixture('web-only');
    const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
    (spec.components[0]!)['i18n'] = { index: { maxTier: 3 } };
    writeJson(root, '.gco.spec.json', spec);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json components.web.i18n.index: unknown field. | correct it in .gco.spec.json.',
    ]);
    delete (spec.components[0]!)['i18n'];
    spec.i18n['index'] = { maxTier: 3 };
    writeJson(root, '.gco.spec.json', spec);
    expect(runPreflight(root, 'sync')).toEqual([]);
    runSync(root);
    const sets = readJson<{ components: Record<string, { indexed: string[]; shipped: string[] }> }>(root, 'i18n/resolved-sets.json');
    expect(sets.components['web']?.indexed).toEqual(sets.components['web']?.shipped);
  });

  it('Catalogs: refuses identicalAllowed beside translate: false, naming the key', () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    Object.assign(en['brand.name']!, { identicalAllowed: true });
    writeJson(root, 'i18n/en.json', en);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      'i18n/en.json brand.name: has "identicalAllowed" beside "translate": false, which keeps the English in every language; drop one. | correct it in i18n/en.json.',
    ]);
  });

  it.each(['constructor', 'toString', '__proto__'])('Catalogs: refuses an en.json key and a field named %s, which every object already has', (name) => {
    const root = translatedFixture('web-only');
    const file = path.join(root, 'i18n/en.json');
    const original = readFileSync(file, 'utf8');
    // Written as text: an object literal or an assignment would set the prototype for `__proto__`.
    writeFileSync(file, original.replace('{', `{ "${name}": { "message": "Hi", "context": "A greeting on the home page." },`));
    expect(lines(runPreflight(root, 'sync'))).toContain(
      `i18n/en.json ${name}: is a name every JavaScript object already has. | rename the key in i18n/en.json.`,
    );
    writeFileSync(file, original.replace('"message"', `"${name}": 1, "message"`));
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      expect.stringContaining(`has an unknown field "${name}"; the fields are message, context,`),
    ]);
  });

  it("Catalogs: refuses an en.json field it does not know or of the wrong type, naming the key; accepts each field's type", () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    const valid = structuredClone(en);
    Object.assign(en['home.title']!, { maxLength: '60', maxlength: 60 });
    Object.assign(en['home.greeting']!, { placeholders: ['name'], tone: '', identicalAllowed: 'yes' });
    Object.assign(en['library.count']!, { translate: 'no', maxLength: 0 });
    Object.assign(en['legal.terms']!, { maxLength: 12.5, placeholders: { name: 5 } });
    writeJson(root, 'i18n/en.json', en);
    const fix = 'correct it in i18n/en.json.';
    const fields = 'message, context, maxLength, placeholders, tone, translate, identicalAllowed';
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `i18n/en.json home.title: "maxLength" must be a positive whole number. | ${fix}`,
      `i18n/en.json home.title: has an unknown field "maxlength"; the fields are ${fields}. | ${fix}`,
      `i18n/en.json home.greeting: "placeholders" must be an object of placeholder names to descriptions. | ${fix}`,
      `i18n/en.json home.greeting: "tone" must be a string. | ${fix}`,
      `i18n/en.json home.greeting: "identicalAllowed" must be true or false. | ${fix}`,
      `i18n/en.json library.count: "translate" must be true or false. | ${fix}`,
      `i18n/en.json library.count: "maxLength" must be a positive whole number. | ${fix}`,
      `i18n/en.json legal.terms: "maxLength" must be a positive whole number. | ${fix}`,
      `i18n/en.json legal.terms: "placeholders" must be an object of placeholder names to descriptions. | ${fix}`,
    ]);
    Object.assign(valid['home.title']!, { maxLength: 60, tone: 'warm', translate: true, identicalAllowed: true });
    Object.assign(valid['home.greeting']!, { placeholders: { name: "the reader's name" } });
    writeJson(root, 'i18n/en.json', valid);
    expect(lines(runPreflight(root, 'sync'))).toEqual([]);
  });

  it('Language files: a deleted catalog is refused for check, naming the fix; sync is exempt and writes it', () => {
    const root = translatedFixture('web-only');
    rmSync(path.join(root, 'i18n/ru.json'));
    expect(lines(runPreflight(root, 'check'))).toEqual(['i18n/ru.json: missing. | run gco-i18n sync.']);
    expect(runPreflight(root, 'sync')).toEqual([]);
    expect(runSync(root).written).toContain('i18n/ru.json');
    expect(readJson(root, 'i18n/ru.json')).toEqual({ 'brand.name': 'Nightale' });
  });
});
