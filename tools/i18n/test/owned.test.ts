import { rmSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { pseudoLocalize } from '@galanov-and-co/i18n/build';
import type { TranslationCatalog } from '@galanov-and-co/i18n/build';

import { readLock, writeLock } from '../src/lock/format.js';
import { recordCatalog, valueHash } from '../src/lock/hash.js';
import { LOCK_FILE } from '../src/product.js';
import { fakeClient } from '../src/translate/client.js';
import { translate } from '../src/translate/run.js';
import { copyFixture, lines, read, readJson, runCheck, runPreflight, runSync, translatedFixture, write, writeJson } from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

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
    catalog['seo.home.title'] = { message: 'Bedtime stories for every night', manual: true };
    writeJson(root, file, catalog);
    const problems = runPreflight(root);
    // The lock records the catalog as translate wrote it, so restoring it removes the marks.
    expect(lines(problems)).toEqual([
      `${file}: marks home.title, seo.home.title "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual. | restore the file (git checkout -- ${file}); if the committed file carries the mark, delete home.title, seo.home.title from ${file}, then run gco-i18n translate, which writes each from English.`,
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
    // No translate recorded the file, so the committed file may carry the mark: restoring cannot be the way out.
    expect(lines(runPreflight(root))).toEqual([
      'i18n/en-XA.json: marks home.title "manual": true; en-XA is a pseudo-locale, which translate writes from English, so none of its values is manual. | delete home.title from i18n/en-XA.json, then run gco-i18n translate, which writes each from English.',
    ]);
  });

  // A translate before PD-111 kept the mark and recorded the entry as manual: the committed file carries it.
  it('leads a mark an earlier translate settled out by deleting the key, not by restoring', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    const file = 'i18n/en-XA.json';
    const lockFile = path.join(root, LOCK_FILE);
    const catalog = readJson<Catalog>(root, file);
    catalog['home.title'] = { message: 'Welcome to Nightale', manual: true };
    const lock = readLock(lockFile);
    const entries = lock.entries['en-XA'] ?? {};
    entries['home.title'] = { source: entries['home.title']?.source ?? '', value: valueHash('Welcome to Nightale'), kind: 'manual' };
    recordCatalog(lock, 'en-XA', catalog as TranslationCatalog);
    writeLock(lockFile, lock);
    writeJson(root, file, catalog);
    const deleteIt = 'delete home.title from i18n/en-XA.json, then run gco-i18n translate, which writes each from English.';
    expect(lines(runPreflight(root))).toEqual([
      `${file}: marks home.title "manual": true; en-XA is a pseudo-locale, which translate writes from English, so none of its values is manual. | ${deleteIt}`,
    ]);
    // The mark removed by hand: the value still differs from what the lock records for translate's file.
    catalog['home.title'] = 'Welcome to Nightale';
    writeJson(root, file, catalog);
    expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand; translate owns this file. | ${deleteIt}`]);
    // The advice taken: the preflight passes, and translate writes the key from English.
    delete catalog['home.title'];
    writeJson(root, file, catalog);
    expect(runPreflight(root)).toEqual([]);
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    expect(readJson<Catalog>(root, file)['home.title']).toBe(pseudoLocalize('Welcome to Nightale', 'en-XA', { keep: KEEP }));
    expect(readLock(lockFile).entries['en-XA']?.['home.title']?.kind).toBe('pseudo');
    expect(runPreflight(root)).toEqual([]);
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
