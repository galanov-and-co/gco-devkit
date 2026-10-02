import { rmSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { lines, read, readJson, runCheck, runPreflight, runSync, translatedFixture, write, writeJson } from './helpers.js';

type Catalog = Record<string, string | { message: string; manual?: boolean }>;

describe('Owned files: the hand-edit refusal and the manual exception', () => {
  it('refuses a hand-edited sync surface, naming the file and the fix; restored, no refusal', () => {
    const root = translatedFixture('web-mobile-worker');
    const file = 'frontend/src/i18n/locales.ts';
    const original = read(root, file);
    write(root, file, original.replace("'ru', ", "'ru', 'de', "));
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `${file}: edited by hand; sync owns this file. | restore it (git checkout -- ${file}), make the change in .gco.spec.json, then run sync.`,
    ]);
    expect(() => runSync(root)).toThrow(/edited by hand/);
    expect(read(root, file)).not.toBe(original);
    write(root, file, original);
    expect(runPreflight(root)).toEqual([]);
  });

  it('refuses a hand-edited i18n/resolved-sets.json, which sync owns though it sits beside the catalogs', () => {
    const root = translatedFixture('web-only');
    const file = 'i18n/resolved-sets.json';
    const original = read(root, file);
    write(root, file, original.replace('"ru"', '"de"'));
    expect(read(root, file)).not.toBe(original);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `${file}: edited by hand; sync owns this file. | restore it (git checkout -- ${file}), make the change in .gco.spec.json, then run sync.`,
    ]);
    write(root, file, original);
    expect(runPreflight(root)).toEqual([]);
  });

  it('refuses a catalog value edited without "manual", naming the file and key', () => {
    const root = translatedFixture('web-only');
    const catalog = readJson<Catalog>(root, 'i18n/fr.json');
    catalog['home.title'] = 'Bienvenue sur Nightale';
    writeJson(root, 'i18n/fr.json', catalog);
    expect(lines(runPreflight(root))).toEqual([
      'i18n/fr.json: edited by hand (home.title); translate owns this file. | mark each edited value "manual": true, or restore the file (git checkout -- i18n/fr.json).',
    ]);
  });

  it('allows the same edit marked "manual": true, and a new manual value', () => {
    const root = translatedFixture('web-only');
    const catalog = readJson<Catalog>(root, 'i18n/fr.json');
    catalog['home.title'] = { message: 'Bienvenue sur Nightale', manual: true };
    writeJson(root, 'i18n/fr.json', catalog);
    expect(runPreflight(root)).toEqual([]);
    expect(runCheck(root)).toEqual([]);
  });

  // decisions.md PD-111 gap 2: translate writes a pseudo-locale from English, so no value in it is manual.
  it.each(['en-XA', 'ar-XB'])('refuses a value marked "manual": true in the pseudo-locale %s, naming the catalog', (tag) => {
    const root = translatedFixture('web-only');
    const file = `i18n/${tag}.json`;
    const original = read(root, file);
    const catalog = readJson<Catalog>(root, file);
    catalog['home.title'] = { message: 'Welcome to Nightale', manual: true };
    writeJson(root, file, catalog);
    const problems = runPreflight(root);
    expect(lines(problems)).toEqual([
      `${file}: marks home.title "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual. | restore the file (git checkout -- ${file}).`,
    ]);
    expect(problems[0]?.language).toBe(tag);
    // The control: the same edit, marked the same way, in a real language passes.
    const fr = readJson<Catalog>(root, 'i18n/fr.json');
    fr['home.title'] = { message: 'Welcome to Nightale', manual: true };
    writeJson(root, 'i18n/fr.json', fr);
    expect(lines(runPreflight(root))).toEqual(lines(problems));
    write(root, file, original);
    expect(runPreflight(root)).toEqual([]);
  });

  it('refuses a manual pseudo-locale value the lock does not record the catalog for yet', () => {
    const root = translatedFixture('web-only');
    const lock = readJson<{ files: Record<string, string> }>(root, 'i18n/translate.lock');
    delete lock.files['i18n/en-XA.json'];
    writeJson(root, 'i18n/translate.lock', lock);
    // The control: unrecorded and unmarked, the Owned row has nothing to say about the catalog.
    expect(runPreflight(root)).toEqual([]);
    const catalog = readJson<Catalog>(root, 'i18n/en-XA.json');
    catalog['home.title'] = { message: 'Welcome to Nightale', manual: true };
    writeJson(root, 'i18n/en-XA.json', catalog);
    expect(lines(runPreflight(root)).map((line) => line.split(';')[0])).toEqual(['i18n/en-XA.json: marks home.title "manual": true']);
  });

  it('refuses an unmarked edit to a pseudo-locale without advising "manual"', () => {
    const root = translatedFixture('web-only');
    const catalog = readJson<Catalog>(root, 'i18n/en-XA.json');
    catalog['home.title'] = 'Welcome to Nightale';
    writeJson(root, 'i18n/en-XA.json', catalog);
    expect(lines(runPreflight(root))).toEqual([
      'i18n/en-XA.json: edited by hand (home.title); translate owns this file. | restore the file (git checkout -- i18n/en-XA.json); a pseudo-locale takes no "manual" value.',
    ]);
  });

  it('allows the manual entry a fixture was translated with (manual-entry fixture)', () => {
    const root = translatedFixture('manual-entry');
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toEqual({ message: 'Bonjour, {name} !', manual: true });
    expect(runCheck(root)).toEqual([]);
  });

  it('does not count a deleted surface as an edit: sync writes it again, and check reports it out of date', () => {
    const root = translatedFixture('web-only');
    rmSync(path.join(root, 'frontend/src/i18n/astro-i18n.ts'));
    expect(runPreflight(root)).toEqual([]);
    expect(lines(runCheck(root))).toEqual([
      'frontend/src/i18n/astro-i18n.ts: out of date: sync would write it differently. | run gco-i18n sync.',
    ]);
    expect(runSync(root).written).toEqual(['frontend/src/i18n/astro-i18n.ts']);
    expect(runCheck(root)).toEqual([]);
  });
});
