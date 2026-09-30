import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readsCatalogsOf, RUNTIME, TOOL } from '../src/preflight/versions.js';
import { formatReport } from '../src/problem.js';
import { copyFixture, lines, read, readJson, runPreflight, runSync, translatedFixture, write, writeJson } from './helpers.js';

describe('preflight', () => {
  it('passes a synced, translated product', () => {
    expect(runPreflight(translatedFixture('web-mobile-worker'))).toEqual([]);
  });

  it("reports the design's example, every problem at once, and nothing is changed", () => {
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
        '    fix: restore it (git checkout -- mobile/app/src/utils/i18n/locales.ts), make the change in .gco.spec.json, then run sync.',
        '',
        '  i18n/brief.md',
        '    missing.',
        '    fix: write the product brief.',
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
    pkg('frontend', RUNTIME.name, '0.0.1');
    pkg('.', RUNTIME.name, RUNTIME.version);
    expect(lines(runPreflight(root))).toEqual([
      `package.json @galanov-and-co/i18n-tool: this is gco-i18n ${TOOL.version}; the product installed 9.9.9. | run the product's own tool: pnpm install, then pnpm exec gco-i18n.`,
      `frontend/package.json @galanov-and-co/i18n: installed 0.0.1; gco-i18n ${TOOL.version} compiles for ${RUNTIME.version}. | install @galanov-and-co/i18n ^${RUNTIME.version} there, or the gco-i18n release built on 0.0.1.`,
    ]);
  });

  it('Versions: accepts an installed i18n of the same major and a newer minor or patch; refuses an older minor or another major', () => {
    const [major, minor] = RUNTIME.version.split('.').map(Number) as [number, number];
    const compatible = [RUNTIME.version, `${major}.${minor}.99`, `${major}.${minor + 1}.0`];
    // The next major is refused whatever its minor: one at this minor, which the minor rule alone would accept.
    const incompatible = [`${major + 1}.0.0`, `${major + 1}.${minor}.0`, ...(minor > 0 ? [`${major}.${minor - 1}.0`] : [])];
    for (const version of [...compatible, ...incompatible]) {
      const root = translatedFixture('web-only');
      mkdirSync(path.join(root, 'frontend/node_modules', RUNTIME.name), { recursive: true });
      writeFileSync(path.join(root, 'frontend/node_modules', RUNTIME.name, 'package.json'), JSON.stringify({ name: RUNTIME.name, version }));
      const refused = runPreflight(root).map((p) => p.key);
      expect({ version, refused }).toEqual({ version, refused: incompatible.includes(version) ? [RUNTIME.name] : [] });
    }
    expect(incompatible.length).toBe(minor > 0 ? 3 : 2);
    expect(readsCatalogsOf('0.3.1', '0.3.0')).toBe(true);
    expect(readsCatalogsOf('0.4.0', '0.3.0')).toBe(false);
  });

  it('Versions: refuses any component shipping haw or ps on an intl-datetimeformat below 7.8.0, naming them', () => {
    const DATE = '@formatjs/intl-datetimeformat';
    const product = (add: readonly string[], installs: Readonly<Record<string, string>>, appPath?: string, tier = 3): string => {
      const root = copyFixture('web-mobile-worker');
      // At tier 3 the web and Worker components ship haw (tier 3) and ps (tier 1); the app narrows to tier 0 and adds `add`.
      const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
      spec.i18n['maxTier'] = tier;
      const app = spec.components.find((c) => c['type'] === 'mobile') as Record<string, unknown>;
      app['i18n'] = add.length > 0 ? { maxTier: 0, add: [...add] } : { maxTier: 0 };
      if (appPath !== undefined) {
        app['path'] = appPath;
        mkdirSync(path.join(root, appPath), { recursive: true });
      }
      writeJson(root, '.gco.spec.json', spec);
      for (const [dir, version] of Object.entries(installs)) {
        mkdirSync(path.join(root, dir, 'node_modules', DATE), { recursive: true });
        writeFileSync(path.join(root, dir, 'node_modules', DATE, 'package.json'), JSON.stringify({ name: DATE, version }));
      }
      return root;
    };
    const HAW = "haw's date data throws when it is registered";
    const PS = "ps's date data defaults to the Persian calendar, which those releases cannot format";
    const refusal = (file: string, version: string, languages: string, reasons: string): string =>
      `${file} ${DATE}: installed ${version}; ${languages} cannot format dates below 7.8.0: ${reasons}. | use intl-datetimeformat 7.8.0 or later: install ${DATE} ^7.8.0 there.`;
    // Each component type, on its own install: the web page's and the Worker's date data fail as the app's do.
    const own = { frontend: '7.5.2', 'mobile/app': '7.5.2', 'workers/api': '7.5.2' };
    expect(lines(runPreflight(product(['haw', 'ps'], own), 'sync'))).toEqual([
      refusal('frontend/package.json', '7.5.2', 'haw and ps', `${HAW}; ${PS}`),
      refusal('mobile/app/package.json', '7.5.2', 'haw and ps', `${HAW}; ${PS}`),
      refusal('workers/api/package.json', '7.5.2', 'haw and ps', `${HAW}; ${PS}`),
    ]);
    expect(lines(runPreflight(product([], { 'workers/api': '7.7.9' }), 'sync'))).toEqual([
      refusal('workers/api/package.json', '7.7.9', 'haw and ps', `${HAW}; ${PS}`),
    ]);
    // Hoisted to the root, which every component resolves: one refusal, naming what any of them ships.
    expect(lines(runPreflight(product(['ps'], { '.': '7.7.9' }), 'sync'))).toEqual([
      refusal('package.json', '7.7.9', 'haw and ps', `${HAW}; ${PS}`),
    ]);
    // Every directory between the app and the root is searched, as Node and Metro resolve: here `apps/`.
    expect(lines(runPreflight(product(['haw', 'ps'], { apps: '7.5.2' }, 'apps/mobile'), 'sync'))).toEqual([
      refusal('apps/package.json', '7.5.2', 'haw and ps', `${HAW}; ${PS}`),
    ]);
    // The nearest install wins: the app's own over `apps/`'s, and over the root's.
    expect(runPreflight(product(['haw', 'ps'], { 'apps/mobile': '7.8.0', apps: '7.5.2' }, 'apps/mobile'), 'sync')).toEqual([]);
    const current = { frontend: '7.8.0', 'mobile/app': '7.8.0', 'workers/api': '7.8.0' };
    expect(runPreflight(product(['haw', 'ps'], { ...current, '.': '7.5.2' }), 'sync')).toEqual([]);
    expect(runPreflight(product(['haw'], { 'mobile/app': '7.10.0' }), 'sync')).toEqual([]);
    // An older major is below 7.8.0 whatever its minor.
    expect(lines(runPreflight(product(['haw'], { 'mobile/app': '6.9.0' }), 'sync'))).toEqual([
      refusal('mobile/app/package.json', '6.9.0', 'haw', HAW),
    ]);
    // Control: a product that ships neither passes at 7.5.2, on every component and the root.
    expect(runPreflight(product([], { ...own, '.': '7.5.2' }, undefined, 0), 'sync')).toEqual([]);
  });

  it('Versions: refuses a mobile app shipping a language its date-data lookup has no file for, and writes nothing', () => {
    // kmr (tier 2) has no date file of its own; web and Worker reach ku's through i18n, the app finds none (gco-devkit#652).
    const product = (appAdd: readonly string[]): string => {
      const root = copyFixture('web-mobile-worker');
      const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
      spec.i18n['maxTier'] = 2;
      const app = spec.components.find((c) => c['type'] === 'mobile') as Record<string, unknown>;
      app['i18n'] = appAdd.length > 0 ? { maxTier: 0, add: [...appAdd] } : { maxTier: 0 };
      writeJson(root, '.gco.spec.json', spec);
      return root;
    };
    const root = product(['kmr']);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json components.app.i18n: app (mobile) ships kmr, but its date-data lookup finds no @formatjs/intl-datetimeformat file for it (gco-devkit#652). | stop app shipping kmr until gco-devkit#652 lands: take kmr out of its add, or lower its maxTier below kmr\'s tier.',
    ]);
    expect(runPreflight(root, 'check').map((p) => p.language)).toContain('kmr');
    expect(() => runSync(root)).toThrow(/gco-devkit#652/);
    expect(existsSync(path.join(root, 'mobile/app/src/utils/i18n/intl-data.ts'))).toBe(false);
    // Control: the web page and the Worker ship kmr here too, and are not refused; the app without kmr syncs.
    const control = product([]);
    expect(runPreflight(control, 'sync')).toEqual([]);
    runSync(control);
    expect(read(control, 'mobile/app/src/utils/i18n/intl-data.ts')).not.toContain('kmr');
  });

  it('Spec: an unknown field, an unknown language, an excluded language in add and a widening component, at once', () => {
    const root = copyFixture('web-only');
    const spec = readJson(root, '.gco.spec.json') as { i18n: Record<string, unknown>; components: Record<string, unknown>[] };
    spec.i18n['colour'] = 'blue';
    spec.i18n['omit'] = ['xx'];
    (spec.components[0] as Record<string, unknown>)['i18n'] = { maxTier: 2, add: ['aii'] };
    writeJson(root, '.gco.spec.json', spec);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json i18n.colour: unknown field. | correct it in .gco.spec.json.',
      '.gco.spec.json i18n.omit: "xx" is not a registry language. | correct it in .gco.spec.json.',
      ".gco.spec.json components.web.i18n.maxTier: 2 is above the product's 0; a component only narrows. | correct it in .gco.spec.json.",
      '.gco.spec.json components.web.i18n.add: "aii" is excluded from the registry; its reason is under `excluded` in registry/languages.yaml. | correct it in .gco.spec.json.',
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
    expect(lines(runPreflight(product('web', '/frontend'), 'sync'))).toEqual([
      '.gco.spec.json components.web.path: "/frontend" is absolute; a component\'s path is relative to the product root. | correct it in .gco.spec.json.',
    ]);
    expect(lines(runPreflight(product('api', '../x'), 'sync'))).toEqual([
      '.gco.spec.json components.api.path: "../x" is outside the product root. | correct it in .gco.spec.json.',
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
    (en['home.title'] as Record<string, unknown>)['context'] = ' ';
    (en['home.greeting'] as Record<string, unknown>)['message'] = 'Hello, {name';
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

  it('Spec: an index outside the set is refused on a component, and clamped to the shipped set on the product', () => {
    const root = copyFixture('web-only');
    const spec = readJson(root, '.gco.spec.json') as { i18n: Record<string, unknown>; components: Record<string, unknown>[] };
    (spec.components[0] as Record<string, unknown>)['i18n'] = { index: { maxTier: 3 } };
    writeJson(root, '.gco.spec.json', spec);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      '.gco.spec.json components.web.i18n.index: unknown field. | correct it in .gco.spec.json.',
    ]);
    delete (spec.components[0] as Record<string, unknown>)['i18n'];
    spec.i18n['index'] = { maxTier: 3 };
    writeJson(root, '.gco.spec.json', spec);
    expect(runPreflight(root, 'sync')).toEqual([]);
    runSync(root);
    const sets = readJson(root, 'i18n/resolved-sets.json') as { components: Record<string, { indexed: string[]; shipped: string[] }> };
    expect(sets.components['web']?.indexed).toEqual(sets.components['web']?.shipped);
  });

  it("Catalogs: refuses an en.json field it does not know or of the wrong type, naming the key; accepts each field's type", () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    const valid = structuredClone(en);
    Object.assign(en['home.title'] as Record<string, unknown>, { maxLength: '60', maxlength: 60 });
    Object.assign(en['home.greeting'] as Record<string, unknown>, { placeholders: ['name'], tone: '' });
    Object.assign(en['library.count'] as Record<string, unknown>, { translate: 'no', maxLength: 0 });
    Object.assign(en['legal.terms'] as Record<string, unknown>, { maxLength: 12.5, placeholders: { name: 5 } });
    writeJson(root, 'i18n/en.json', en);
    const fix = 'correct it in i18n/en.json.';
    const fields = 'message, context, maxLength, placeholders, tone, translate';
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `i18n/en.json home.title: "maxLength" must be a positive whole number. | ${fix}`,
      `i18n/en.json home.title: has an unknown field "maxlength"; the fields are ${fields}. | ${fix}`,
      `i18n/en.json home.greeting: "placeholders" must be an object of placeholder names to descriptions. | ${fix}`,
      `i18n/en.json home.greeting: "tone" must be a string. | ${fix}`,
      `i18n/en.json library.count: "translate" must be true or false. | ${fix}`,
      `i18n/en.json library.count: "maxLength" must be a positive whole number. | ${fix}`,
      `i18n/en.json legal.terms: "maxLength" must be a positive whole number. | ${fix}`,
      `i18n/en.json legal.terms: "placeholders" must be an object of placeholder names to descriptions. | ${fix}`,
    ]);
    Object.assign(valid['home.title'] as Record<string, unknown>, { maxLength: 60, tone: 'warm', translate: true });
    Object.assign(valid['home.greeting'] as Record<string, unknown>, { placeholders: { name: "the reader's name" } });
    writeJson(root, 'i18n/en.json', valid);
    expect(lines(runPreflight(root, 'sync'))).toEqual([]);
  });

  it('Language files: a deleted catalog is refused for check, naming the fix; sync is exempt and writes it (PD-14)', () => {
    const root = translatedFixture('web-only');
    rmSync(path.join(root, 'i18n/ru.json'));
    expect(lines(runPreflight(root, 'check'))).toEqual(['i18n/ru.json: missing. | run gco-i18n sync.']);
    expect(runPreflight(root, 'sync')).toEqual([]);
    expect(runSync(root).written).toContain('i18n/ru.json');
    expect(read(root, 'i18n/ru.json')).toBe('{}\n');
  });
});
