import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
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

const deleteAdvice = (keys: string[], file = 'i18n/en-XA.json'): string =>
  `delete ${keys.join(', ')} from ${file}, then run gco-i18n translate, which writes each from English.`;

const unrecordedAdvice = (keys: string[], file: string): string =>
  `delete ${keys.join(', ')} from ${file}, then run gco-i18n translate, which writes each from English; or mark each "manual": true to keep your own value.`;

const reconcileAdvice = (file: string): string =>
  `mark each edited value "manual": true, or restore the file (git checkout -- ${file}). After a merge, take ${LOCK_FILE} and every catalog but i18n/en.json from one side's pre-merge commit, HEAD^1 for yours or HEAD^2 for the other branch's (MERGE_HEAD before committing; never your branch's name) (git checkout <side> -- ${LOCK_FILE} i18n/<tag>.json …), then run gco-i18n sync and gco-i18n translate.`;

function del(root: string, file: string, keys: string[]): void {
  const catalog = readJson<Catalog>(root, file);
  for (const key of keys) delete catalog[key];
  writeJson(root, file, catalog);
}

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
      `i18n/fr.json: edited by hand (home.title); translate owns this file. | ${reconcileAdvice('i18n/fr.json')}`,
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

  // decisions.md PD-111 gap 2: translate writes a pseudo-locale from English, so no value in it is manual. Every fix
  // is to delete the keys: the Owned row reads a deleted key as what translate recorded, and translate writes it again.
  it.each(['en-XA', 'ar-XB'])('refuses a value marked "manual": true in the pseudo-locale %s, naming the catalog', (tag) => {
    const root = translatedFixture('web-only');
    const file = `i18n/${tag}.json`;
    const original = read(root, file);
    const catalog = readJson<Catalog>(root, file);
    catalog['home.title'] = { message: 'Welcome to Nightale', manual: true };
    catalog['seo.home.title'] = { message: 'Bedtime stories for every night', manual: true };
    writeJson(root, file, catalog);
    const problems = runPreflight(root);
    expect(lines(problems)).toEqual([
      `${file}: marks home.title, seo.home.title "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual. | delete home.title, seo.home.title from ${file}, then run gco-i18n translate, which writes each from English.`,
    ]);
    expect(problems[0]?.language).toBe(tag);
    // The control: the same edit, marked the same way, in a real language passes.
    const fr = readJson<Catalog>(root, 'i18n/fr.json');
    fr['home.title'] = { message: 'Welcome to Nightale', manual: true };
    writeJson(root, 'i18n/fr.json', fr);
    expect(lines(runPreflight(root))).toEqual(lines(problems));
    write(root, file, original);
    expect(runPreflight(root)).toEqual([]);
    // The advice taken: deleted, the keys are no edit.
    del(root, file, ['home.title', 'seo.home.title']);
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
    expect(lines(runPreflight(root))).toEqual([
      `i18n/en-XA.json: marks home.title "manual": true; en-XA is a pseudo-locale, which translate writes from English, so none of its values is manual. | ${deleteAdvice(['home.title'])}`,
    ]);
  });

  it('refuses an unmarked edit to a pseudo-locale without advising "manual"; deleted, the key is no edit', () => {
    const root = translatedFixture('web-only');
    const catalog = readJson<Catalog>(root, 'i18n/en-XA.json');
    catalog['home.title'] = 'Welcome to Nightale';
    writeJson(root, 'i18n/en-XA.json', catalog);
    expect(lines(runPreflight(root))).toEqual([
      `i18n/en-XA.json: edited by hand (home.title); translate owns this file. | ${deleteAdvice(['home.title'])}`,
    ]);
    del(root, 'i18n/en-XA.json', ['home.title']);
    expect(runPreflight(root)).toEqual([]);
  });

  it('still counts a deleted key as an edit in a real language', () => {
    const root = translatedFixture('web-only');
    del(root, 'i18n/fr.json', ['home.title']);
    expect(lines(runPreflight(root))).toEqual([
      `i18n/fr.json: edited by hand (home.title); translate owns this file. | ${reconcileAdvice('i18n/fr.json')}`,
    ]);
  });

  it('names a real-language value whose recorded manual mark was removed', () => {
    const root = translatedFixture('web-only');
    const file = 'i18n/fr.json';
    const catalog = readJson<Catalog>(root, file);
    catalog['home.title'] = { message: 'Bienvenue', manual: true };
    writeJson(root, file, catalog);
    const lockFile = path.join(root, LOCK_FILE);
    const lock = readLock(lockFile);
    const entries = lock.entries['fr'] ?? {};
    entries['home.title'] = { source: entries['home.title']?.source ?? '', value: valueHash('Bienvenue'), kind: 'manual' };
    recordCatalog(lock, 'fr', readJson<TranslationCatalog>(root, file));
    writeLock(lockFile, lock);
    expect(runPreflight(root)).toEqual([]);
    catalog['home.title'] = 'Bienvenue';
    writeJson(root, file, catalog);
    expect(lines(runPreflight(root))).toEqual([
      `${file}: edited by hand (home.title); translate owns this file. | ${reconcileAdvice(file)}`,
    ]);
  });

  it('takes a deleted manual value in a real language as no edit: translate writes the key again', () => {
    const root = translatedFixture('web-only');
    const file = 'i18n/fr.json';
    const catalog = readJson<Catalog>(root, file);
    catalog['home.title'] = { message: 'Bienvenue', manual: true };
    writeJson(root, file, catalog);
    const lockFile = path.join(root, LOCK_FILE);
    const lock = readLock(lockFile);
    const entries = lock.entries['fr'] ?? {};
    entries['home.title'] = { source: entries['home.title']?.source ?? '', value: valueHash('Bienvenue'), kind: 'manual' };
    writeLock(lockFile, lock);
    del(root, file, ['home.title']);
    expect(runPreflight(root)).toEqual([]);
  });

  it('decides per key: a catalog whose values all agree with the lock passes whatever hash the lock records for it', () => {
    const root = translatedFixture('web-only');
    const lockFile = path.join(root, LOCK_FILE);
    const lock = readLock(lockFile);
    lock.files['i18n/en-XA.json'] = lock.files['i18n/ru.json'] as string;
    lock.files['i18n/fr.json'] = lock.files['i18n/ru.json'] as string;
    writeLock(lockFile, lock);
    // A pseudo-locale's deleted key is no edit.
    del(root, 'i18n/en-XA.json', ['home.title']);
    expect(runPreflight(root)).toEqual([]);
  });

  // PD-113: the lock is no tamper seal. A value edited together with its entry is what a merge of two translates leaves.
  it('passes a value edited together with its lock entry', () => {
    const root = translatedFixture('web-only');
    const catalog = readJson<Catalog>(root, 'i18n/fr.json');
    catalog['home.title'] = 'Bienvenue';
    writeJson(root, 'i18n/fr.json', catalog);
    const lockFile = path.join(root, LOCK_FILE);
    const lock = readLock(lockFile);
    (lock.entries['fr']?.['home.title'] as { value: string }).value = valueHash('Bienvenue');
    writeLock(lockFile, lock);
    expect(runPreflight(root)).toEqual([]);
  });

  it.each(['en-XA', 'fr'])('names an added key with no entry in %s', (tag) => {
    const root = translatedFixture('web-only');
    const file = `i18n/${tag}.json`;
    const catalog = readJson<Catalog>(root, file);
    catalog['home.extra'] = 'Extra';
    writeJson(root, file, catalog);
    const fix = tag === 'fr' ? unrecordedAdvice(['home.extra'], file) : deleteAdvice(['home.extra'], file);
    expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand (home.extra); translate owns this file. | ${fix}`]);
  });

  it.each(['en-XA', 'fr'])('a value whose lock entry was lost in %s: deleting it and translating clears it', async (tag) => {
    const root = translatedFixture('web-only');
    const file = `i18n/${tag}.json`;
    const lockFile = path.join(root, LOCK_FILE);
    const lock = readLock(lockFile);
    delete lock.entries[tag]?.['home.title'];
    writeLock(lockFile, lock);
    const fix = tag === 'fr' ? unrecordedAdvice(['home.title'], file) : deleteAdvice(['home.title'], file);
    expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand (home.title); translate owns this file. | ${fix}`]);
    del(root, file, ['home.title']);
    expect(runPreflight(root)).toEqual([]);
    expect((await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS })).problems).toEqual([]);
    expect(readLock(lockFile).entries[tag]?.['home.title']).toBeDefined();
    expect(runPreflight(root)).toEqual([]);
    expect(lines(runCheck(root))).toEqual([]);
    expect((await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS })).problems).toEqual([]);
  });

  describe('a pseudo-locale mark already committed: one delete, then translate, clears it', () => {
    const file = 'i18n/en-XA.json';
    const refusal = (keys: string[]) =>
      `${file}: marks ${keys.join(', ')} "manual": true; en-XA is a pseudo-locale, which translate writes from English, so none of its values is manual. | ${deleteAdvice(keys)}`;

    async function translated(): Promise<string> {
      const root = copyFixture('web-only');
      runSync(root);
      await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      expect(runPreflight(root)).toEqual([]);
      return root;
    }

    function mark(root: string, key: string, message: string): void {
      const catalog = readJson<Catalog>(root, file);
      catalog[key] = { message, manual: true };
      writeJson(root, file, catalog);
    }

    /** What a translate before PD-111 did with the mark: recorded the entry as manual and the file's hash. */
    function settle(root: string, key: string, message: string): void {
      const lockFile = path.join(root, LOCK_FILE);
      const lock = readLock(lockFile);
      const entries = lock.entries['en-XA'] ?? {};
      entries[key] = { source: entries[key]?.source ?? '', value: valueHash(message), kind: 'manual' };
      recordCatalog(lock, 'en-XA', readJson<TranslationCatalog>(root, file));
      writeLock(lockFile, lock);
    }

    async function translatesBack(root: string, keys: string[]): Promise<void> {
      expect(runPreflight(root)).toEqual([]);
      await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      const entries = readLock(path.join(root, LOCK_FILE)).entries['en-XA'] ?? {};
      for (const key of keys) {
        expect(readJson<Catalog>(root, file)[key]).toBe(pseudoLocalize(en[key]?.message ?? '', 'en-XA', { keep: KEEP }));
        expect(entries[key]?.kind).toBe('pseudo');
      }
      expect(runPreflight(root)).toEqual([]);
    }

    it('a mark committed without a translate: the lock still records the key as pseudo', async () => {
      const root = await translated();
      mark(root, 'home.title', 'Hand');
      expect(lines(runPreflight(root))).toEqual([refusal(['home.title'])]);
      del(root, file, ['home.title']);
      await translatesBack(root, ['home.title']);
    });

    // A translate before PD-111 kept the mark and recorded the entry as manual.
    it('a mark an earlier translate settled, also when the mark is then removed by hand', async () => {
      const root = await translated();
      mark(root, 'home.title', 'Hand');
      settle(root, 'home.title', 'Hand');
      expect(lines(runPreflight(root))).toEqual([refusal(['home.title'])]);
      const catalog = readJson<Catalog>(root, file);
      catalog['home.title'] = 'Hand';
      writeJson(root, file, catalog);
      expect(lines(runPreflight(root))).toEqual([
        `${file}: edited by hand (home.title); translate owns this file. | ${deleteAdvice(['home.title'])}`,
      ]);
      del(root, file, ['home.title']);
      await translatesBack(root, ['home.title']);
    });

    it('a settled mark beside a fresh one', async () => {
      const root = await translated();
      mark(root, 'home.title', 'Hand');
      settle(root, 'home.title', 'Hand');
      mark(root, 'home.greeting', 'Hand {name}');
      expect(lines(runPreflight(root))).toEqual([refusal(['home.title', 'home.greeting'])]);
      del(root, file, ['home.title', 'home.greeting']);
      await translatesBack(root, ['home.title', 'home.greeting']);
    });

    it('a settled mark removed by hand beside an unmarked edit', async () => {
      const root = await translated();
      mark(root, 'home.title', 'Hand');
      settle(root, 'home.title', 'Hand');
      const catalog = readJson<Catalog>(root, file);
      catalog['home.title'] = 'Hand';
      catalog['home.greeting'] = 'Edited {name}';
      writeJson(root, file, catalog);
      expect(lines(runPreflight(root))).toEqual([
        `${file}: edited by hand (home.title, home.greeting); translate owns this file. | ${deleteAdvice(['home.title', 'home.greeting'])}`,
      ]);
      del(root, file, ['home.title', 'home.greeting']);
      await translatesBack(root, ['home.title', 'home.greeting']);
    });

    it('a key deleted from the pseudo-locale, then dropped from English: translate removes its entry, and stays clean', async () => {
      const root = await translated();
      del(root, file, ['home.title']);
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      delete en['home.title'];
      writeJson(root, 'i18n/en.json', en);
      expect(runPreflight(root)).toEqual([]);
      runSync(root);
      await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      runSync(root);
      const lock = readLock(path.join(root, LOCK_FILE));
      for (const tag of ['en-XA', 'ar-XB', 'fr']) expect(lock.entries[tag]?.['home.title']).toBeUndefined();
      expect(runPreflight(root)).toEqual([]);
      expect(lines(runCheck(root))).toEqual([]);
      (en['home.greeting'] as { message: string }).message = 'Hi there, {name}!';
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      const again = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      expect(again.problems).toEqual([]);
      expect(runPreflight(root)).toEqual([]);
    });
  });

  // decisions.md PD-12: a lock conflict is resolved by taking either side and running translate again.
  describe('two branches translate different English changes; the merge conflicts only in the catalogs\' records', () => {
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const tr = async (root: string) => translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });

    async function branch(root: string, name: string, key: string, message: string): Promise<void> {
      git(root, 'switch', '-q', '-c', name, 'main');
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      (en[key] as { message: string }).message = message;
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      expect((await tr(root)).problems).toEqual([]);
      runSync(root);
      git(root, 'commit', '-q', '-a', '-m', name);
    }

    it.each(['ours', 'theirs'])('-X %s: the preflight passes, translate runs clean, check is clean', async (strategy) => {
      const root = copyFixture('web-only');
      runSync(root);
      await tr(root);
      runSync(root);
      git(root, 'init', '-q', '-b', 'main');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'base');
      await branch(root, 'a', 'home.greeting', 'Hi there, {name}!');
      await branch(root, 'b', 'seo.home.title', 'Nightale: stories at night');
      expect(() => git(root, 'merge', '-q', '--no-edit', 'a')).toThrow();
      expect(git(root, 'diff', '--name-only', '--diff-filter=U').trim()).toBe(LOCK_FILE);
      const conflicted = git(root, 'diff').split('\n').filter((line) => /^[+-]{2}/.test(line) === false && /^[ +-][ +-]\s+"i18n\//.test(line));
      for (const tag of ['en-XA', 'fr']) expect(conflicted.some((line) => line.includes(`"i18n/${tag}.json"`))).toBe(true);
      git(root, 'merge', '--abort');
      git(root, 'merge', '-q', '--no-edit', '-X', strategy, 'a');
      expect(runPreflight(root)).toEqual([]);
      expect((await tr(root)).problems).toEqual([]);
      expect(runPreflight(root)).toEqual([]);
      expect(lines(runCheck(root))).toEqual([]);
    });

    // Neighbours in the sorted lock: the branches' entry lines conflict, and either side's lines leave one key's
    // catalog values differing from its entries, which no restore changes.
    it.each([
      ['ours', 'HEAD^1'],
      ['theirs', 'HEAD^2'],
    ])('neighbouring keys, -X %s: following the printed recovery ends clean with both English changes', async (strategy, side) => {
      const root = copyFixture('web-only');
      runSync(root);
      await tr(root);
      runSync(root);
      git(root, 'init', '-q', '-b', 'main');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'base');
      await branch(root, 'a', 'home.title', 'Welcome back to Nightale');
      await branch(root, 'b', 'legal.terms', 'Read the <link>terms</link> before you begin.');
      expect(() => git(root, 'merge', '-q', '--no-edit', 'a')).toThrow();
      expect(git(root, 'diff', '--name-only', '--diff-filter=U').trim()).toBe(LOCK_FILE);
      git(root, 'merge', '--abort');
      git(root, 'merge', '-q', '--no-edit', '-X', strategy, 'a');
      const refused = lines(runPreflight(root));
      for (const file of ['i18n/fr.json', 'i18n/ru.json']) expect(refused.some((line) => line.startsWith(`${file}: `) && line.endsWith(reconcileAdvice(file)))).toBe(true);
      const catalogs = readdirSync(path.join(root, 'i18n'))
        .filter((name) => name.endsWith('.json') && name !== 'en.json' && name !== 'resolved-sets.json')
        .map((name) => `i18n/${name}`);
      // The side taken is the one the printed fix names.
      for (const line of refused.filter((l) => l.startsWith('i18n/fr.json: '))) expect(line).toContain(`${side} for`);
      git(root, 'checkout', side, '--', LOCK_FILE, ...catalogs);
      runSync(root);
      expect((await tr(root)).problems).toEqual([]);
      expect(runPreflight(root)).toEqual([]);
      expect(lines(runCheck(root))).toEqual([]);
      expect((await tr(root)).problems).toEqual([]);
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      expect([en['home.title']?.message, en['legal.terms']?.message]).toEqual(['Welcome back to Nightale', 'Read the <link>terms</link> before you begin.']);
    });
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
