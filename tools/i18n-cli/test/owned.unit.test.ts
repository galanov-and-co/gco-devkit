import { pseudoLocalize } from '@galanov-and-co/i18n/build';
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { check } from '../src/check/index.js';
import { readLock, writeLock } from '../src/lock/format.js';
import { recordCatalog, sourceHash, valueHash } from '../src/lock/hash.js';
import { formatReport } from '../src/problem.js';
import { LOCK_FILE, readProduct, SPEC_FILE } from '../src/product.js';
import { fakeClient, fakeTranslation } from '../src/translate/client.js';
import type { TranslateRequest } from '../src/translate/client.js';
import { translate } from '../src/translate/run.js';
import {
  copyFixture,
  lines,
  recoveryLine,
  RESOLVE_ENGLISH,
  SEE_RECOVERY,
  TAKE_ONE_SIDE,
  read,
  readJson,
  runCheck,
  runPreflight,
  runSync,
  syncEditAdvice,
  translatedFixture,
  write,
  writeJson,
} from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

type Catalog = Record<string, string | { message: string; manual?: boolean }>;

const deleteAdvice = (keys: string[], file = 'i18n/en-XA.json'): string =>
  `delete ${keys.join(', ')} from ${file}, then run gco-i18n translate --max-calls 0, which writes each from English.`;

const unrecordedAdvice = (keys: string[], file: string): string =>
  `delete ${keys.join(', ')} from ${file}, then run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>, which writes each from English; or mark each "manual": true to keep your own value. ${SEE_RECOVERY}`;

const reconcileAdvice = (file: string): string =>
  `mark each edited value "manual": true, or restore the file (git checkout -- ${file}). ${SEE_RECOVERY}`;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** `root` as a repository with one commit, so a printed `git checkout -- <file>` can be run as printed. */
function committed(root: string): string {
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

/** The keys of English that are `translate: false`, which sync copies into every catalog, and the others. */
function keysOf(root: string): { copied: string[]; translated: string[] } {
  const en = readJson<SourceCatalog>(root, 'i18n/en.json');
  const copied = Object.keys(en).filter((key) => en[key]!['translate'] === false);
  return { copied, translated: Object.keys(en).filter((key) => !copied.includes(key)) };
}

/** The catalog sync creates for a language: its copies alone. */
function createdCatalog(root: string): string {
  const en = readJson<SourceCatalog>(root, 'i18n/en.json');
  return `${JSON.stringify(Object.fromEntries(keysOf(root).copied.map((key) => [key, en[key]!.message])), null, 2)}\n`;
}

function del(root: string, file: string, keys: string[]): void {
  const catalog = readJson<Catalog>(root, file);
  for (const key of keys) delete catalog[key];
  writeJson(root, file, catalog);
}

describe('Owned files: the hand-edit refusal and the manual exception', () => {
  it('refuses a hand-edited sync surface, naming the file and the fix; restored, no refusal', () => {
    const root = translatedFixture('web-mobile-worker');
    const file = 'website/src/i18n/locales.ts';
    const original = read(root, file);
    write(root, file, original.replace("'ru', ", "'ru', 'de', "));
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `${file}: edited by hand; sync owns this file. | ${syncEditAdvice(file)}`,
      recoveryLine(root),
    ]);
    expect(() => runSync(root)).toThrow(/edited by hand/);
    expect(read(root, file)).not.toBe(original);
    write(root, file, original);
    expect(runPreflight(root)).toEqual([]);
  });

  // A merge that takes one side's hash for a sync output both branches regenerated leaves sync's own output under
  // the other side's hash: it is no hand edit, and the next sync records its hash.
  it.each(['website/src/i18n/messages.d.ts', 'website/src/i18n/locales.ts', 'i18n/resolved-sets.json'])(
    'takes %s as sync\'s when it equals what sync writes now, whatever hash the lock records',
    (file) => {
      const root = translatedFixture('web-only');
      const lockFile = path.join(root, LOCK_FILE);
      const lock = readLock(lockFile);
      const recorded = lock.files[file];
      lock.files[file] = lock.files['i18n/fr.json']!;
      writeLock(lockFile, lock);
      expect(runPreflight(root)).toEqual([]);
      expect(runCheck(root)).toEqual([]);
      expect(runSync(root).written).toEqual([LOCK_FILE]);
      expect(readLock(lockFile).files[file]).toBe(recorded);
      // The control: the same file edited is refused under either hash.
      write(root, file, `${read(root, file)}\n`);
      expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand; sync owns this file. | ${syncEditAdvice(file)}`, recoveryLine(root)]);
      const again = readLock(lockFile);
      again.files[file] = lock.files['i18n/fr.json']!;
      writeLock(lockFile, again);
      expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand; sync owns this file. | ${syncEditAdvice(file)}`, recoveryLine(root)]);
    },
  );

  it('refuses a sync output edited to match no English: what sync writes is decided from the current en.json', () => {
    const root = translatedFixture('web-only');
    const file = 'website/src/i18n/messages.d.ts';
    const en = readJson<Record<string, { message: string; context: string }>>(root, 'i18n/en.json');
    const before = read(root, file);
    en['home.subtitle'] = { message: 'Stories for tonight', context: 'Line under the heading.' };
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    const added = read(root, file);
    expect(added).not.toBe(before);
    // The types of an English this product no longer has: neither the recorded hash nor sync's output.
    write(root, file, before);
    expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand; sync owns this file. | ${syncEditAdvice(file)}`, recoveryLine(root)]);
  });

  it("refuses a sync output holding another output's content: sync's output is decided per file", () => {
    const root = translatedFixture('web-only');
    const file = 'website/src/i18n/astro-i18n.ts';
    write(root, file, read(root, 'website/src/i18n/locales.ts'));
    expect(lines(runPreflight(root))).toEqual([`${file}: edited by hand; sync owns this file. | ${syncEditAdvice(file)}`, recoveryLine(root)]);
  });

  it('refuses a sync output holding conflict markers with the recovery alone', () => {
    const root = translatedFixture('web-only');
    const file = 'website/src/i18n/messages.d.ts';
    write(root, file, `<<<<<<< HEAD\n${read(root, file)}=======\nexport {};\n>>>>>>> a\n`);
    expect(lines(runPreflight(root))).toEqual([`${file}: has merge conflict markers; sync owns this file. | ${TAKE_ONE_SIDE}`, recoveryLine(root)]);
  });

  it('names in the recovery only the recorded paths git tracks, so the printed restore runs as printed', () => {
    const root = committed(translatedFixture('web-only'));
    // A catalog the lock records whose file was deleted and committed with no sync run since.
    const recorded = Object.keys(readLock(path.join(root, LOCK_FILE)).files);
    expect(recorded).toContain('i18n/ru.json');
    git(root, 'rm', '-q', 'i18n/ru.json');
    git(root, 'commit', '-q', '-m', 'drop ru');
    const fr = readJson<Catalog>(root, 'i18n/fr.json');
    fr['home.title'] = 'Bonjour à la main';
    writeJson(root, 'i18n/fr.json', fr);
    // An untracked catalog the lock records: git restore refuses it too when the side lacks it.
    write(root, 'i18n/zz.json', '{}\n');
    const lock = readLock(path.join(root, LOCK_FILE));
    lock.files['i18n/zz.json'] = 'x';
    writeLock(path.join(root, LOCK_FILE), lock);
    const kept = recorded.filter((file) => file !== 'i18n/ru.json');
    const problems = runPreflight(root);
    expect(lines(problems).at(-1)).toBe(recoveryLine(root, kept));
    const paths = (/-- (.+?), then/.exec(problems.at(-1)?.fix ?? '')!)[1]!;
    git(root, 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths.split(' '));
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.title']).not.toBe('Bonjour à la main');
  });

  it('sync stops recording a catalog no component ships, and still lists one the tree lacks, whose translations stay refused as deleted', () => {
    const root = translatedFixture('web-only');
    const lockFile = path.join(root, LOCK_FILE);
    const before = readLock(lockFile).files;
    rmSync(path.join(root, 'i18n/fr.json'));
    const spec = readJson<{ i18n: { omit: string[] } }>(root, SPEC_FILE);
    spec.i18n.omit.push('ru');
    writeJson(root, SPEC_FILE, spec);
    expect(Object.keys(before)).toEqual(expect.arrayContaining(['i18n/fr.json', 'i18n/ru.json']));
    runSync(root);
    const files = readLock(lockFile).files;
    expect(read(root, 'i18n/fr.json')).toBe(createdCatalog(root));
    expect(files['i18n/fr.json']).toEqual(expect.any(String));
    expect(lines(runPreflight(root))[0]).toMatch(/^i18n\/fr\.json: deletes home\.greeting, home\.title, legal\.terms, library\.count, seo\.home\.title, which English still has; /);
    expect(Object.keys(files)).not.toContain('i18n/ru.json');
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['i18n/en-XA.json', 'i18n/ar-XB.json']));
  });

  it('refuses a hand edit to a catalog deleted, synced, then restored from git', () => {
    const root = committed(translatedFixture('web-only'));
    rmSync(path.join(root, 'i18n/fr.json'));
    runSync(root);
    git(root, 'checkout', '--', 'i18n/fr.json');
    const fr = readJson<Catalog>(root, 'i18n/fr.json');
    fr['legal.terms'] = 'Lisez les <link>conditions</link> faites main.';
    writeJson(root, 'i18n/fr.json', fr);
    expect(lines(runPreflight(root))).toEqual([expect.stringMatching(/^i18n\/fr\.json: edited by hand \(legal\.terms\); translate owns this file\. \| /), recoveryLine(root)]);
  });

  describe("a shipped language's catalog the lock's files does not list", () => {
    const file = 'i18n/fr.json';
    const omit = (root: string, tags: string[]): void => {
      const spec = readJson<{ i18n: { omit: string[] } }>(root, SPEC_FILE);
      writeJson(root, SPEC_FILE, { ...spec, i18n: { ...spec.i18n, omit: [...spec.i18n.omit.filter((tag) => tag !== 'fr' && tag !== 'ru'), ...tags] } });
      runSync(root);
    };

    const listed = (root: string): string[] => Object.keys(readLock(path.join(root, LOCK_FILE)).files);

    /** `tags` omitted and their catalogs deleted, then shipped again: sync creates each catalog with its copies alone, and the lock keeps the entries. */
    function shippedAgain(tags = ['fr'], translated = translatedFixture('web-only')): string {
      const root = committed(translated);
      omit(root, tags);
      for (const tag of tags) rmSync(path.join(root, `i18n/${tag}.json`));
      omit(root, []);
      for (const tag of tags) {
        expect(read(root, `i18n/${tag}.json`)).toBe(createdCatalog(root));
        expect(listed(root)).not.toContain(`i18n/${tag}.json`);
        expect(Object.keys(readLock(path.join(root, LOCK_FILE)).entries[tag] ?? {})).toContain('home.title');
      }
      return root;
    }

    /** The catalog restored from git in place of a translate. */
    function restored(): string {
      const root = shippedAgain();
      git(root, 'checkout', '--', file);
      return root;
    }

    /** The recovery with the catalog among the lock's paths. */
    const recovery = (root: string): string => recoveryLine(root, [...listed(root), file]);

    function edit(root: string, change: (catalog: Catalog) => void, at = file): void {
      const catalog = readJson<Catalog>(root, at);
      change(catalog);
      writeJson(root, at, catalog);
    }

    it('passes while its values agree with the entries, and no sync records it', () => {
      const root = restored();
      expect(runPreflight(root)).toEqual([]);
      expect(runCheck(root)).toEqual([]);
      // The restored values reach the built catalog; the lock is not written.
      expect(runSync(root).written).toEqual(['website/public/_i18n/fr.json']);
      expect(listed(root)).not.toContain(file);
    });

    it('takes the catalog sync creates as no edit: check names each key but the copies missing, and translate fills and lists it', async () => {
      const root = shippedAgain();
      expect(runPreflight(root, 'translate')).toEqual([]);
      const keys = keysOf(root).translated;
      expect(lines(runCheck(root))).toEqual(keys.map((key) => `${file} ${key}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`));
      const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      expect(run.problems).toEqual([]);
      expect(run.written).toEqual([file, LOCK_FILE]);
      expect(listed(root)).toContain(file);
      expect(lines(runCheck(root))).toEqual([]);
    });

    it('stays unlisted through a translate with nothing to write for it, and an edit is still refused', async () => {
      const root = restored();
      const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      expect([run.problems, run.calls, run.written]).toEqual([[], 0, []]);
      expect(listed(root)).not.toContain(file);
      edit(root, (catalog) => (catalog['home.title'] = 'Bienvenue sur Nightale'));
      expect(lines(runPreflight(root, 'translate'))[0]).toBe(`${file}: edited by hand (home.title); translate owns this file. | ${reconcileAdvice(file)}`);
    });

    it('is listed again by a translate that writes one of its keys', async () => {
      const root = restored();
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
      expect([run.problems, run.languages['fr']?.translated]).toEqual([[], 1]);
      expect(run.written).toEqual([file, LOCK_FILE]);
      expect(listed(root)).toContain(file);
    });

    // translate writes every value of a catalog it has written none of, so a value there is not yet its own.
    it('leaves one holding no key the lock has an entry for to check and translate', () => {
      const root = shippedAgain();
      const lock = readLock(path.join(root, LOCK_FILE));
      delete lock.entries['fr'];
      writeLock(path.join(root, LOCK_FILE), lock);
      write(root, file, read(root, 'i18n/ru.json'));
      expect(runPreflight(root)).toEqual([]);
      const [copy, translation] = lines(runCheck(root));
      expect(copy).toBe(`${file} brand.name: stale: not recorded in translate.lock. | run gco-i18n sync.`);
      expect(translation).toMatch(/^i18n\/fr\.json \S+: stale: not recorded in translate\.lock\. \| run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>\.$/);
      // The merge recovery names the files the row holds, so not this one.
      edit(root, (catalog) => (catalog['home.title'] = 'Добро пожаловать домой'), 'i18n/ru.json');
      expect(lines(runPreflight(root))).toEqual([expect.stringMatching(/^i18n\/ru\.json: edited by hand \(home\.title\)/), recoveryLine(root)]);
    });

    it('refuses a value edited by hand as it does in a listed catalog, and the recovery names the catalog', () => {
      const root = restored();
      edit(root, (catalog) => (catalog['home.title'] = 'Bienvenue sur Nightale'));
      const report = [`${file}: edited by hand (home.title); translate owns this file. | ${reconcileAdvice(file)}`, recovery(root)];
      expect(lines(runPreflight(root))).toEqual(report);
      expect(lines(runCheck(root))).toEqual(report);
      expect(() => runSync(root)).toThrow(/edited by hand/);
      // The control: the same edit with the catalog listed reads the same, recovery included.
      const lock = readLock(path.join(root, LOCK_FILE));
      recordCatalog(lock, 'fr', readJson<TranslationCatalog>(root, file));
      writeLock(path.join(root, LOCK_FILE), lock);
      expect(lines(runPreflight(root))).toEqual(report);
      expect(report[1]).toBe(recoveryLine(root));
      // Marked manual, the edit is the one the row allows.
      edit(root, (catalog) => (catalog['home.title'] = { message: 'Bienvenue sur Nightale', manual: true }));
      delete lock.files[file];
      writeLock(path.join(root, LOCK_FILE), lock);
      expect(runPreflight(root)).toEqual([]);
    });

    it('refuses a deleted value English still has; the printed restore clears it', () => {
      const root = restored();
      del(root, file, ['home.title']);
      expect(lines(runPreflight(root))).toEqual([
        `${file}: deletes home.title, which English still has; translate owns this file. | restore the file (git checkout -- ${file}). ${SEE_RECOVERY}`,
        recovery(root),
      ]);
      git(root, 'checkout', '--', file);
      expect(runPreflight(root)).toEqual([]);
    });

    it('refuses a key with no entry', () => {
      const root = restored();
      edit(root, (catalog) => (catalog['home.extra'] = 'Extra'));
      expect(lines(runPreflight(root))).toEqual([
        `${file}: edited by hand (home.extra); translate owns this file. | ${unrecordedAdvice(['home.extra'], file)}`,
        recovery(root),
      ]);
      // A key English has, its value left with no entry: the row's refusal in check too, not check's "stale: not recorded".
      git(root, 'checkout', '--', file);
      const lock = readLock(path.join(root, LOCK_FILE));
      delete lock.entries['fr']?.['home.title'];
      writeLock(path.join(root, LOCK_FILE), lock);
      expect(lines(runCheck(root))).toEqual([
        `${file}: edited by hand (home.title); translate owns this file. | ${unrecordedAdvice(['home.title'], file)}`,
        recovery(root),
      ]);
    });

    it('reads a key named like an Object.prototype member as one the lock has no entry for', () => {
      const root = shippedAgain();
      writeJson(root, file, { constructor: 'x' });
      expect(runPreflight(root)).toEqual([]);
      git(root, 'checkout', '--', file);
      // A computed key: `catalog.constructor` would be typed as `Object.prototype.constructor`.
      const key = 'constructor';
      edit(root, (catalog) => (catalog[key] = 'x'));
      expect(lines(runPreflight(root))).toEqual([
        `${file}: edited by hand (constructor); translate owns this file. | ${unrecordedAdvice(['constructor'], file)}`,
        recovery(root),
      ]);
    });

    it("holds a pseudo-locale's by the pseudo-locale's rules: a deleted key is no edit, an edited one is deleted and written again", () => {
      const root = translatedFixture('web-only');
      const lock = readLock(path.join(root, LOCK_FILE));
      delete lock.files['i18n/en-XA.json'];
      writeLock(path.join(root, LOCK_FILE), lock);
      del(root, 'i18n/en-XA.json', ['home.title']);
      expect(runPreflight(root)).toEqual([]);
      edit(root, (catalog) => (catalog['home.greeting'] = 'Edited {name}'), 'i18n/en-XA.json');
      expect(lines(runPreflight(root))).toEqual([
        `i18n/en-XA.json: edited by hand (home.greeting); translate owns this file. | ${deleteAdvice(['home.greeting'])}`,
      ]);
    });

    it('leaves an orphan to the orphan row: an edited catalog no component ships is not held to the entries', () => {
      const root = translatedFixture('web-only');
      omit(root, ['fr']);
      expect(listed(root)).not.toContain(file);
      edit(root, (catalog) => {
        catalog['home.title'] = 'Bienvenue sur Nightale';
        catalog['home.extra'] = 'Extra';
        delete catalog['home.greeting'];
      });
      expect(runPreflight(root)).toEqual([]);
      expect(lines(runCheck(root))).toEqual([
        `${file}: orphan: no component ships this language. | delete ${file}, or add fr to the product set in .gco.spec.json.`,
      ]);
    });

    const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));

    describe('filled part way by a translate that stops', () => {
      const cap = { budget: 30, spend: { goAhead: 'g1', maxCalls: 2, maxOutputTokens: 1_000_000 } };
      /** A client whose French for `key` has the wrong placeholder, which the validators refuse. */
      const refusing = (key: string) =>
        fakeClient({
          keep: KEEP,
          translate: (item, request) => ({ message: item.key === key ? 'Bonjour, {nom} !' : fakeTranslation(item.english, request.language, KEEP) }),
        });

      /**
       * What a stopped run leaves: the catalog listed with part of the keys, no entry for a key it lacks, the
       * qualification record counting the model keys it holds, `check` naming each key it lacks missing, `sync`
       * running, and the next `translate` writing them.
       */
      async function expectResumable(root: string): Promise<void> {
        const keys = Object.keys(readJson(root, 'i18n/en.json'));
        const catalog = readJson(root, file);
        const left = keys.filter((key) => !Object.hasOwn(catalog, key));
        expect(left.length).toBeGreaterThan(0);
        expect(left.length).toBeLessThan(keys.length);
        expect(listed(root)).toContain(file);
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        expect(lines(runCheck(root)).filter((line) => line.startsWith(file))).toEqual(left.map((key) => `${file} ${key}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`));
        const entries = lockOf(root).entries['fr'] ?? {};
        expect(Object.keys(entries).filter((key) => left.includes(key))).toEqual([]);
        expect(lockOf(root).languages['fr']?.keys).toBe(Object.values(entries).filter((entry) => entry.kind === 'model').length);
        runSync(root);
        const next = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
        expect(next.problems).toEqual([]);
        expect(lines(runCheck(root)).filter((line) => line.startsWith(file))).toEqual([]);
      }

      it('by a key the validators refuse', async () => {
        const root = shippedAgain();
        const run = await translate(root, { client: refusing('home.greeting'), cells: CELLS, only: ['fr'] });
        expect(run.languages['fr']?.failed.map((f) => f.key)).toEqual(['home.greeting']);
        await expectResumable(root);
      });

      it('by a go-ahead spent between two batches', async () => {
        const root = shippedAgain();
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], ...cap });
        expect(run.aborted).toMatch(/2 of 2 calls/);
        await expectResumable(root);
      });

      it('by a go-ahead spent between two batches of a run on named keys', async () => {
        const root = shippedAgain();
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], keys: ['home.title'], ...cap });
        expect(run.aborted).toMatch(/2 of 2 calls/);
        await expectResumable(root);
      });

      it('by a call that throws after the first batch', async () => {
        const root = shippedAgain();
        const client = fakeClient({ keep: KEEP, fail: (_request, n) => n === 3 });
        await expect(translate(root, { client, cells: CELLS, only: ['fr'], budget: cap.budget })).rejects.toThrow('fake: call 3 failed');
        await expectResumable(root);
      });

      it('the control: a language never excluded stops under the same cap the same way', async () => {
        const root = copyFixture('web-only');
        runSync(root);
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], ...cap });
        expect(run.aborted).toMatch(/2 of 2 calls/);
        await expectResumable(root);
      });

      it('the control: a key refused in a listed catalog that holds its earlier value keeps its entry, and check says stale', async () => {
        const root = translatedFixture('web-only');
        const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
        (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
        writeJson(root, 'i18n/en.json', en);
        runSync(root);
        const before = lockOf(root).entries['fr']?.['home.greeting'];
        const run = await translate(root, { client: refusing('home.greeting'), cells: CELLS, only: ['fr'] });
        expect(run.languages['fr']?.failed.map((f) => f.key)).toEqual(['home.greeting']);
        expect(lockOf(root).entries['fr']?.['home.greeting']).toEqual(before);
        expect(lines(runCheck(root)).filter((line) => line.startsWith(file))).toEqual([
          `${file} home.greeting: stale: the English, its context or its limits changed. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`,
        ]);
      });

      it('keeps the entry of a manual value deleted from a listed catalog when the run does not write the key', async () => {
        const root = translatedFixture('web-only');
        edit(root, (catalog) => (catalog['home.greeting'] = { message: 'Salut, {name} !', manual: true }));
        const settled = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
        expect(settled.problems).toEqual([]);
        const entry = lockOf(root).entries['fr']?.['home.greeting'];
        expect(entry?.kind).toBe('manual');
        del(root, file, ['home.greeting']);
        expect(runPreflight(root, 'translate')).toEqual([]);
        const run = await translate(root, { client: refusing('home.greeting'), cells: CELLS, only: ['fr'] });
        expect(run.languages['fr']?.failed.map((f) => f.key)).toEqual(['home.greeting']);
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        expect(lines(runCheck(root)).filter((line) => line.startsWith(file))).toEqual([`${file} home.greeting: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`]);
        expect(lockOf(root).entries['fr']?.['home.greeting']).toEqual(entry);
      });
    });

    describe('left with every entry by a translate that stops before it writes the catalog', () => {
      const spend = (maxCalls: number) => ({ goAhead: 'g1', maxCalls, maxOutputTokens: 1_000_000 });

      /**
       * What such a run leaves of `tag`, though it wrote the lock for its ledger: the entries and the qualification
       * record of `before`, and the catalog as sync created it and unlisted. Restored from git, the catalog passes with no call.
       */
      async function expectUntouched(root: string, before: ReturnType<typeof lockOf>, tag = 'fr'): Promise<void> {
        const at = `i18n/${tag}.json`;
        const after = lockOf(root);
        expect(after.ledger).not.toEqual(before.ledger);
        expect(read(root, at)).toBe(createdCatalog(root));
        expect(listed(root)).not.toContain(at);
        expect(after.entries[tag]).toEqual(before.entries[tag]);
        expect(after.languages[tag]).toEqual(before.languages[tag]);
        git(root, 'checkout', '--', at);
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        expect(lines(runCheck(root))).toEqual([]);
        const next = await translate(root, { client: fakeClient({ keep: KEEP, fail: () => true }), cells: CELLS });
        expect([next.problems, next.calls, next.written]).toEqual([[], 0, []]);
      }

      it('by a first call that throws under a go-ahead with room', async () => {
        const root = shippedAgain();
        const before = lockOf(root);
        const client = fakeClient({ keep: KEEP, fail: (_request, n) => n === 1 });
        await expect(translate(root, { client, cells: CELLS, only: ['fr'], spend: spend(10) })).rejects.toThrow('fake: call 1 failed');
        await expectUntouched(root, before);
      });

      it('by a go-ahead spent inside its first batch, after a paid call', async () => {
        const root = shippedAgain();
        const before = lockOf(root);
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], budget: 30, spend: spend(1) });
        expect([run.aborted, run.calls, run.written]).toEqual([expect.stringMatching(/1 of 1 calls/), 1, [LOCK_FILE]]);
        await expectUntouched(root, before);
      });

      it('by a go-ahead already spent', async () => {
        const root = shippedAgain();
        const before = lockOf(root);
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], spend: spend(0) });
        expect([run.aborted, run.calls, run.written]).toEqual([expect.stringMatching(/0 of 0 calls/), 0, [LOCK_FILE]]);
        await expectUntouched(root, before);
      });

      it('by a go-ahead already spent in a run on named keys; in the restored catalog such a run translates the named key alone', async () => {
        const root = shippedAgain();
        const before = lockOf(root);
        const named = { cells: CELLS, only: ['fr'], keys: ['home.title'] };
        const spent = await translate(root, { client: fakeClient({ keep: KEEP }), ...named, spend: spend(0) });
        expect([spent.aborted, spent.calls, spent.written]).toEqual([expect.stringMatching(/0 of 0 calls/), 0, [LOCK_FILE]]);
        await expectUntouched(root, before);
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), ...named });
        expect([run.problems, run.calls, run.languages['fr']?.unchanged]).toEqual([[], 2, ['home.title']]);
        expect(Object.keys(lockOf(root).entries['fr'] ?? {})).toEqual(Object.keys(before.entries['fr'] ?? {}));
        expect(listed(root)).toContain(file);
        expect(lines(runCheck(root))).toEqual([]);
      });

      it('by a go-ahead spent at the end of the language before it', async () => {
        const root = shippedAgain(['fr', 'ru']);
        const before = lockOf(root);
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, spend: spend(2) });
        expect([run.aborted, run.calls, run.written]).toEqual([expect.stringMatching(/2 of 2 calls/), 2, [file, LOCK_FILE]]);
        expect(Object.keys(readJson(root, file))).toEqual(Object.keys(readJson(root, 'i18n/en.json')));
        await expectUntouched(root, before, 'ru');
      });
    });

    describe('written without a value by a translate whose batches so far are refused whole', () => {
      const refused = 'Bonjour, {nom} !';

      /**
       * What the save of a batch refused whole leaves of a language shipped again: the copies alone listed and recorded, and
       * `check` naming each key missing. The committed catalog put back is then refused as edited by hand, naming its
       * keys; the printed advice, deleting them and running `translate`, ends clean.
       */
      async function expectEmptied(root: string): Promise<void> {
        const { copied, translated } = keysOf(root);
        const missing = translated.map((key) => `${file} ${key}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`);
        const ofFile = (found: string[]): string[] => found.filter((line) => line.startsWith(file));
        expect(read(root, file)).toBe(createdCatalog(root));
        expect(listed(root)).toContain(file);
        expect(Object.entries(lockOf(root).entries['fr'] ?? {}).map(([key, entry]) => [key, entry.kind])).toEqual(copied.map((key) => [key, 'copy']));
        expect(lockOf(root).languages['fr']).toMatchObject({ keys: 0, failing: 0 });
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        expect(ofFile(lines(runCheck(root)))).toEqual(missing);
        git(root, 'checkout', '--', file);
        const held = Object.keys(readJson(root, file)).filter((key) => !copied.includes(key));
        expect(lines(runPreflight(root, 'translate'))[0]).toBe(`${file}: edited by hand (${held.join(', ')}); translate owns this file. | ${unrecordedAdvice(held, file)}`);
        del(root, file, held);
        const next = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
        expect(next.problems).toEqual([]);
        expect(ofFile(lines(runCheck(root)))).toEqual([]);
      }

      it('by a go-ahead spent after the first batch', async () => {
        const root = shippedAgain();
        const first = ['home.title', 'home.greeting'];
        const client = fakeClient({
          keep: KEEP,
          translate: (item, request) => ({ message: first.includes(item.key) ? refused : fakeTranslation(item.english, request.language, KEEP) }),
        });
        const spend = { goAhead: 'g1', maxCalls: 3, maxOutputTokens: 1_000_000 };
        const run = await translate(root, { client, cells: CELLS, only: ['fr'], budget: 30, spend });
        expect([run.aborted, run.calls, run.written]).toEqual([expect.stringMatching(/3 of 3 calls/), 3, [LOCK_FILE]]);
        expect(run.languages['fr']?.failed.map((f) => f.key)).toEqual(first);
        await expectEmptied(root);
      });

      it('by a run that finishes, where English has no value to copy', async () => {
        const translated = translatedFixture('web-only');
        const en = readJson(translated, 'i18n/en.json');
        delete en['brand.name'];
        writeJson(translated, 'i18n/en.json', en);
        runSync(translated);
        expect((await translate(translated, { client: fakeClient({ keep: KEEP }), cells: CELLS })).problems).toEqual([]);
        const root = shippedAgain(['fr'], translated);
        const run = await translate(root, { client: fakeClient({ keep: KEEP, translate: () => ({ message: refused }) }), cells: CELLS, only: ['fr'] });
        expect([run.aborted, run.written, run.languages['fr']?.failed.map((f) => f.key)]).toEqual([undefined, [LOCK_FILE], Object.keys(en)]);
        await expectEmptied(root);
      });
    });

    describe('holding a manual entry whose value the catalog lacks: the entry records the English the value was written for', () => {
      const text = 'Bienvenue sur Nightale';
      const ofFile = (root: string): string[] => lines(runCheck(root)).filter((line) => line.startsWith(file));
      const refusing = (keys: string[]) =>
        fakeClient({
          keep: KEEP,
          translate: (item, request) => ({ message: keys.includes(item.key) ? 'Bonjour, {nom} !' : fakeTranslation(item.english, request.language, KEEP) }),
        });

      /** `fr` translated, its `home.title` a person's value a run has recorded. */
      async function manualTitle(): Promise<string> {
        const root = translatedFixture('web-only');
        edit(root, (catalog) => (catalog['home.title'] = { message: text, manual: true }));
        const settled = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
        expect([settled.problems, settled.calls]).toEqual([[], 0]);
        expect(lockOf(root).entries['fr']?.['home.title']?.kind).toBe('manual');
        return root;
      }

      function changeEnglish(root: string): void {
        const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
        (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
        writeJson(root, 'i18n/en.json', en);
        runSync(root);
      }

      /** The manual value back in the catalog is `stale`; `translate` writes it again with the manual text as reference. */
      async function expectStaleThenWrittenAgain(root: string, missing: string[] = []): Promise<void> {
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        expect(ofFile(root)).toEqual([
          ...missing.map((key) => `${file} ${key}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`),
          `${file} home.title: stale: the English, its context or its limits changed. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`,
        ]);
        const client = fakeClient({ keep: KEEP });
        const next = await translate(root, { client, cells: CELLS, only: ['fr'] });
        expect(next.problems).toEqual([]);
        const sent = (client.requests[0] as TranslateRequest).items.filter((item) => item.key === 'home.title');
        expect(sent.map((item) => item.reference)).toEqual([text]);
        expect(typeof readJson<Catalog>(root, file)['home.title']).toBe('string');
        expect(lockOf(root).entries['fr']?.['home.title']?.kind).toBe('model');
        expect(ofFile(root)).toEqual([]);
      }

      it('shipped again, its English changed, and the first batch refused whole: the restored value is stale and written again', async () => {
        const root = shippedAgain(['fr'], await manualTitle());
        changeEnglish(root);
        const spend = { goAhead: 'g1', maxCalls: 3, maxOutputTokens: 1_000_000 };
        const run = await translate(root, { client: refusing(['home.title', 'home.greeting']), cells: CELLS, only: ['fr'], budget: 30, spend });
        expect([run.aborted, run.calls, run.written]).toEqual([expect.stringMatching(/3 of 3 calls/), 3, [LOCK_FILE]]);
        expect(read(root, file)).toBe(createdCatalog(root));
        expect(listed(root)).toContain(file);
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        git(root, 'checkout', '--', file);
        const others = keysOf(root).translated.filter((key) => key !== 'home.title');
        expect(lines(runPreflight(root, 'translate'))[0]).toBe(`${file}: edited by hand (${others.join(', ')}); translate owns this file. | ${unrecordedAdvice(others, file)}`);
        del(root, file, others);
        await expectStaleThenWrittenAgain(root, others);
      });

      it('deleted by hand from a listed catalog, its English then changed, and its key refused: the restored value is stale and written again', async () => {
        const root = committed(await manualTitle());
        del(root, file, ['home.title']);
        changeEnglish(root);
        const run = await translate(root, { client: refusing(['home.title']), cells: CELLS, only: ['fr'] });
        expect([run.calls, run.languages['fr']?.failed.map((f) => f.key)]).toEqual([3, ['home.title']]);
        expect(ofFile(root)).toEqual([`${file} home.title: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`]);
        git(root, 'checkout', '--', file);
        await expectStaleThenWrittenAgain(root);
      });
    });

    describe('holding the model entry of a value marked manual that no translate has settled: the entry goes like any other', () => {
      const key = 'seo.home.title';
      const text = 'Histoires du soir pour chaque nuit';
      const ofFile = (root: string): string[] => lines(runCheck(root)).filter((line) => line.startsWith(file));
      const sent = (client: ReturnType<typeof fakeClient>): string[] =>
        client.requests.filter((r): r is TranslateRequest => r.kind === 'translate').flatMap((r) => r.items.map((item) => item.key));

      /** `fr` translated and `key` then marked a person's value, which `check` passes; shipped again, and the key's English changed. */
      function unsettled(): string {
        const marked = translatedFixture('web-only');
        edit(marked, (catalog) => (catalog[key] = { message: text, manual: true }));
        expect(ofFile(marked)).toEqual([]);
        expect(lockOf(marked).entries['fr']?.[key]?.kind).toBe('model');
        const root = shippedAgain(['fr'], marked);
        const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
        (en[key] as { message: string }).message = 'Bedtime stories for every evening';
        writeJson(root, 'i18n/en.json', en);
        runSync(root);
        return root;
      }

      /** The value put back is taken as written for today's English: recorded `manual` and current, and never sent to a model. */
      async function expectRecordedCurrent(root: string): Promise<void> {
        expect(lines(runPreflight(root, 'translate'))).toEqual([]);
        const client = fakeClient({ keep: KEEP });
        const next = await translate(root, { client, cells: CELLS, only: ['fr'] });
        expect(next.problems).toEqual([]);
        expect(sent(client)).not.toContain(key);
        expect(readJson<Catalog>(root, file)[key]).toEqual({ message: text, manual: true });
        const english = readJson<SourceCatalog>(root, 'i18n/en.json')[key]!;
        expect(lockOf(root).entries['fr']?.[key]).toEqual({ source: sourceHash(english), value: valueHash(text), kind: 'manual' });
        expect(ofFile(root)).toEqual([]);
      }

      it('its key refused: the entry goes, and the restored catalog is no edit, its value recorded manual against the English of today', async () => {
        const root = unsettled();
        const refusing = fakeClient({
          keep: KEEP,
          translate: (item, request) => ({ message: item.key === key ? 'Bonjour, {nom} !' : fakeTranslation(item.english, request.language, KEEP) }),
        });
        const run = await translate(root, { client: refusing, cells: CELLS, only: ['fr'] });
        expect(run.languages['fr']?.failed.map((f) => f.key)).toEqual([key]);
        expect(lockOf(root).entries['fr']?.[key]).toBeUndefined();
        expect(ofFile(root)).toEqual([`${file} ${key}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`]);
        git(root, 'checkout', '--', file);
        expect(ofFile(root)).toEqual([]);
        await expectRecordedCurrent(root);
      });

      it('the run stopped before its key: the entry goes, and the refusal of the restored catalog names the other keys and not this one', async () => {
        const root = unsettled();
        const spend = { goAhead: 'g1', maxCalls: 2, maxOutputTokens: 1_000_000 };
        const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], budget: 30, spend });
        expect([run.aborted, run.calls]).toEqual([expect.stringMatching(/2 of 2 calls/), 2]);
        expect(Object.keys(lockOf(root).entries['fr'] ?? {}).sort()).toEqual(['brand.name', 'home.greeting', 'home.title']);
        git(root, 'checkout', '--', file);
        const others = ['library.count', 'legal.terms'];
        expect(lines(runPreflight(root, 'translate'))).toEqual([
          `${file}: edited by hand (${others.join(', ')}); translate owns this file. | ${unrecordedAdvice(others, file)}`,
          recoveryLine(root),
        ]);
        del(root, file, others);
        await expectRecordedCurrent(root);
      });
    });

    it('lacking a key English gained, which a run writes before it stops: put back alone it is refused for that key and for each value whose entry went; with the lock as it was before the run it passes, and the next run requests that key alone', async () => {
      const gained = 'home.subtitle';
      const translated = translatedFixture('web-only');
      const en = readJson<SourceCatalog>(translated, 'i18n/en.json');
      writeJson(translated, 'i18n/en.json', { [gained]: { message: 'Stories for tonight', context: 'Line under the heading.' }, ...en });
      runSync(translated);
      const root = shippedAgain(['fr'], translated);
      const before = read(root, LOCK_FILE);
      const spend = { goAhead: 'g1', maxCalls: 2, maxOutputTokens: 1_000_000 };
      const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], budget: 30, spend });
      expect([run.aborted, run.calls]).toEqual([expect.stringMatching(/2 of 2 calls/), 2]);
      expect([Object.keys(readJson(root, file)), Object.keys(lockOf(root).ledger)]).toEqual([[gained, 'home.title', 'brand.name'], ['g1']]);
      git(root, 'checkout', '--', file);
      const others = ['home.greeting', 'library.count', 'legal.terms', 'seo.home.title'];
      expect(lines(runPreflight(root, 'translate'))).toEqual([
        `${file}: edited by hand (${others.join(', ')}); translate owns this file. | ${unrecordedAdvice(others, file)}`,
        `${file}: deletes ${gained}, which English still has; translate owns this file. | restore the file (git checkout -- ${file}). ${SEE_RECOVERY}`,
        recoveryLine(root),
      ]);
      write(root, LOCK_FILE, before);
      expect([lines(runPreflight(root, 'translate')), Object.keys(lockOf(root).ledger)]).toEqual([[], []]);
      // The control that the row reads the catalog: a value changed by hand is refused.
      edit(root, (catalog) => (catalog['home.title'] = 'Bienvenue sur Nightale'));
      expect(lines(runPreflight(root, 'translate'))).toEqual([`${file}: edited by hand (home.title); translate owns this file. | ${reconcileAdvice(file)}`, recovery(root)]);
      git(root, 'checkout', '--', file);
      expect(lines(runCheck(root)).filter((line) => line.startsWith(file))).toEqual([`${file} ${gained}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`]);
      const client = fakeClient({ keep: KEEP });
      const next = await translate(root, { client, cells: CELLS, only: ['fr'] });
      expect(next.problems).toEqual([]);
      expect(client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((item) => item.key).join()}`)).toEqual([`translate fr ${gained}`, `review fr ${gained}`]);
    });

    it('holding the transliterated entry of a value marked manual that no translate has settled, shipped again with its source: the entry goes, and the restored value is recorded manual against the English of today while its source is written again', async () => {
      const pair = ['sr', 'sr-Latn'];
      const [key, source, derived, text] = ['seo.home.title', 'i18n/sr.json', 'i18n/sr-Latn.json', 'Priče za svaku noć'];
      const root = copyFixture('transliterated');
      const ship = (add: string[]): void => {
        const spec = readJson<{ components: { i18n: { add: string[] } }[] }>(root, SPEC_FILE);
        (spec.components[0] as { i18n: { add: string[] } }).i18n.add = add;
        writeJson(root, SPEC_FILE, spec);
        runSync(root);
      };
      const entry = (tag: string) => lockOf(root).entries[tag]?.[key];
      const ofPair = (): string[] => lines(runCheck(root)).filter((line) => pair.some((tag) => line.startsWith(`i18n/${tag}.json`)));
      ship(pair);
      await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: pair });
      edit(root, (catalog) => (catalog[key] = { message: text, manual: true }), derived);
      expect([ofPair(), entry('sr-Latn')?.kind]).toEqual([[], 'transliterated']);
      committed(root);
      ship([]);
      for (const tag of pair) rmSync(path.join(root, `i18n/${tag}.json`));
      ship(pair);
      const en = readJson<SourceCatalog>(root, 'i18n/en.json');
      (en[key] as { message: string }).message = 'Bedtime stories for every evening';
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      const refusing = fakeClient({
        keep: KEEP,
        translate: (item, request) => ({ message: item.key === key ? 'Здраво, {ime}!' : fakeTranslation(item.english, request.language, KEEP) }),
      });
      const run = await translate(root, { client: refusing, cells: CELLS, only: pair });
      expect(run.languages['sr']?.failed.map((f) => f.key)).toEqual([key]);
      expect([pair.map(entry), lines(runPreflight(root, 'translate'))]).toEqual([[undefined, undefined], []]);
      for (const at of [source, derived]) git(root, 'checkout', '--', at);
      expect(lines(runPreflight(root, 'translate'))).toEqual([`${source}: edited by hand (${key}); translate owns this file. | ${unrecordedAdvice([key], source)}`, recoveryLine(root)]);
      del(root, source, [key]);
      const client = fakeClient({ keep: KEEP });
      const next = await translate(root, { client, cells: CELLS, only: pair });
      expect(next.problems).toEqual([]);
      expect(client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((item) => item.key).join()}`)).toEqual([`translate sr ${key}`, `review sr ${key}`]);
      expect(readJson<Catalog>(root, derived)[key]).toEqual({ message: text, manual: true });
      expect(entry('sr-Latn')).toEqual({ source: sourceHash(en[key]!), value: valueHash(text), kind: 'manual' });
      expect(entry('sr')).toMatchObject({ source: sourceHash(en[key]!), kind: 'model' });
      expect(ofPair()).toEqual([]);
    });

    it('leaves one that cannot be read, or holds a value that is no message, to the Catalogs row', () => {
      const root = restored();
      edit(root, (catalog) => {
        catalog['home.title'] = 'Bienvenue sur Nightale';
        (catalog as Record<string, unknown>)['home.greeting'] = 7;
      });
      expect(lines(runPreflight(root))).toEqual([
        `${file} home.greeting: is not a message: write a string, or an object with a "message" string. | correct it, or restore the file (git checkout -- ${file}).`,
      ]);
      write(root, file, '{');
      expect(lines(runPreflight(root))).toEqual([
        expect.stringMatching(/^i18n\/fr\.json: not valid JSON: .+ \| correct the JSON, or restore the file \(git checkout -- i18n\/fr\.json\)\.$/),
      ]);
    });
  });

  it('refuses an i18n/en.json holding conflict markers: resolve it by hand, then the recovery', () => {
    const root = translatedFixture('web-only');
    const en = read(root, 'i18n/en.json');
    write(root, 'i18n/en.json', `<<<<<<< HEAD\n${en}=======\n{}\n>>>>>>> a\n`);
    expect(lines(runPreflight(root))).toEqual([
      `i18n/en.json: has merge conflict markers. | ${RESOLVE_ENGLISH}`,
      recoveryLine(root),
    ]);
    // Not a merge's: the parse error and its own fix, with no recovery.
    write(root, 'i18n/en.json', '{');
    expect(lines(runPreflight(root))).toEqual([expect.stringMatching(/^i18n\/en\.json: .+ \| write the English source catalog\.$/)]);
  });

  it('refuses a lock or catalog holding conflict markers with the recovery, naming every path both sides record', () => {
    const root = translatedFixture('web-only');
    const recorded = Object.keys(readLock(path.join(root, LOCK_FILE)).files);
    const text = read(root, LOCK_FILE);
    const line = text.split('\n').find((l) => l.startsWith('    "website/src/i18n/messages.d.ts": '))!;
    write(root, LOCK_FILE, text.replace(`${line}\n`, `<<<<<<< HEAD\n${line}\n=======\n    "website/src/i18n/extra.ts": "x",\n>>>>>>> a\n`));
    const fr = read(root, 'i18n/fr.json');
    write(root, 'i18n/fr.json', `<<<<<<< HEAD\n${fr}=======\n{}\n>>>>>>> a\n`);
    expect(lines(runPreflight(root))).toEqual([
      `i18n/fr.json: has merge conflict markers. | ${TAKE_ONE_SIDE}`,
      `${LOCK_FILE}: has merge conflict markers. | ${TAKE_ONE_SIDE}`,
      recoveryLine(root, [...recorded, 'website/src/i18n/extra.ts']),
    ]);
  });

  it('prints the merge recovery once, last, after every refusal that points at it, in the report and in check', () => {
    const root = translatedFixture('web-only');
    const fr = readJson<Catalog>(root, 'i18n/fr.json');
    fr['home.title'] = 'Bonjour à la main';
    writeJson(root, 'i18n/fr.json', fr);
    const ru = readJson<Catalog>(root, 'i18n/ru.json');
    ru['home.title'] = 'Привет вручную';
    writeJson(root, 'i18n/ru.json', ru);
    const types = 'website/src/i18n/messages.d.ts';
    write(root, types, `${read(root, types)}// edited\n`);
    rmSync(path.join(root, 'i18n/brief.md'));
    const expected = [
      `i18n/fr.json: edited by hand (home.title); translate owns this file. | ${reconcileAdvice('i18n/fr.json')}`,
      `i18n/ru.json: edited by hand (home.title); translate owns this file. | ${reconcileAdvice('i18n/ru.json')}`,
      `${types}: edited by hand; sync owns this file. | ${syncEditAdvice(types)}`,
      'i18n/brief.md: missing. | write the product brief.',
      recoveryLine(root),
    ];
    expect(lines(runPreflight(root))).toEqual(expected);
    expect(formatReport(runPreflight(root), 'nothing was changed').split('\n')[0]).toBe('i18n: 4 problems, nothing was changed');
    // check reports the budget after the preflight's rows; the recovery still closes the report.
    const spec = readJson<{ i18n: Record<string, unknown> }>(root, SPEC_FILE);
    writeJson(root, SPEC_FILE, { ...spec, i18n: { ...spec.i18n, budget: { bytes: 1 } } });
    expect(lines(check(readProduct(root)))).toEqual([
      ...expected.slice(0, -1),
      expect.stringMatching(/^\.gco\.spec\.json i18n\.budget: raises the budget without a reason\. \| correct i18n\.budget /),
      recoveryLine(root),
    ]);
  });

  it('refuses a hand-edited i18n/resolved-sets.json, which sync owns though it sits beside the catalogs', () => {
    const root = translatedFixture('web-only');
    const file = 'i18n/resolved-sets.json';
    const original = read(root, file);
    write(root, file, original.replace('"ru"', '"de"'));
    expect(read(root, file)).not.toBe(original);
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `${file}: edited by hand; sync owns this file. | ${syncEditAdvice(file)}`,
      recoveryLine(root),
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
      recoveryLine(root),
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

  // translate writes a pseudo-locale from English, so no value in it is manual. Every fix is to delete the keys: the
  // Owned row reads a deleted key as what translate recorded, and translate writes it again.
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
      `${file}: marks home.title, seo.home.title "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual. | delete home.title, seo.home.title from ${file}, then run gco-i18n translate --max-calls 0, which writes each from English.`,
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
    // The control: unmarked, the catalog passes. The walk reads it, as it holds keys the lock has entries for, and
    // skips a value marked manual, so the refusal below is the pseudo-locale loop's.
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

  it('refuses a key deleted in a real language while English has it; the printed restore clears it', () => {
    const root = committed(translatedFixture('web-only'));
    const file = 'i18n/fr.json';
    del(root, file, ['home.title']);
    expect(lines(runPreflight(root))).toEqual([
      `${file}: deletes home.title, which English still has; translate owns this file. | restore the file (git checkout -- ${file}). ${SEE_RECOVERY}`,
      recoveryLine(root),
    ]);
    git(root, 'checkout', '--', file);
    expect(runPreflight(root)).toEqual([]);
  });

  it("check's orphan fix is no edit: a key English dropped, deleted from a real language as check says", async () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, unknown>>(root, 'i18n/en.json');
    delete en['home.title'];
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    const orphans = lines(runCheck(root)).filter((line) => line.includes('home.title: is not in i18n/en.json.'));
    expect(orphans).toContain('i18n/fr.json home.title: is not in i18n/en.json. | delete it from i18n/fr.json.');
    for (const line of orphans) del(root, line.slice(0, line.indexOf(' ')), ['home.title']);
    expect(runPreflight(root)).toEqual([]);
    expect((await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS })).problems).toEqual([]);
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('keeps the entry of a key English dropped until translate writes the catalog without it', async () => {
    const root = translatedFixture('web-only');
    const file = 'i18n/fr.json';
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    delete en['home.title'];
    (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    const ofFile = (root: string): string[] => lines(runCheck(root)).filter((line) => line.startsWith(file));
    const before = ofFile(root);
    expect(before).toEqual([
      `${file} home.title: is not in i18n/en.json. | delete it from ${file}.`,
      `${file} home.greeting: stale: the English, its context or its limits changed. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`,
    ]);
    // A run that stops before its first write for fr writes the lock for its ledger, and the catalog still holds the key.
    const spend = { goAhead: 'g1', maxCalls: 0, maxOutputTokens: 1_000_000 };
    const stopped = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], spend });
    expect([stopped.aborted, stopped.written]).toEqual([expect.stringMatching(/0 of 0 calls/), [LOCK_FILE]]);
    expect(Object.hasOwn(readLock(path.join(root, LOCK_FILE)).entries['fr'] ?? {}, 'home.title')).toBe(true);
    expect(lines(runPreflight(root, 'translate'))).toEqual([]);
    expect(ofFile(root)).toEqual(before);
    const run = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    expect([run.problems, run.written]).toEqual([[], [file, LOCK_FILE]]);
    expect(Object.hasOwn(readJson(root, file), 'home.title')).toBe(false);
    expect(Object.hasOwn(readLock(path.join(root, LOCK_FILE)).entries['fr'] ?? {}, 'home.title')).toBe(false);
    expect(ofFile(root)).toEqual([]);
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
      recoveryLine(root),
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
    lock.files['i18n/en-XA.json'] = lock.files['i18n/ru.json']!;
    lock.files['i18n/fr.json'] = lock.files['i18n/ru.json']!;
    writeLock(lockFile, lock);
    // A pseudo-locale's deleted key is no edit.
    del(root, 'i18n/en-XA.json', ['home.title']);
    expect(runPreflight(root)).toEqual([]);
  });

  // The lock is no tamper seal. A value edited together with its entry is what a merge of two translates leaves.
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
    // A merge can leave a value with no entry (an added key under -X ours), so a real language's refusal points at the recovery.
    expect(lines(runPreflight(root))).toEqual([
      `${file}: edited by hand (home.extra); translate owns this file. | ${fix}`,
      ...(tag === 'fr' ? [recoveryLine(root)] : []),
    ]);
  });

  it.each(['en-XA', 'fr'])('a value whose lock entry was lost in %s: deleting it and translating clears it', async (tag) => {
    const root = translatedFixture('web-only');
    const file = `i18n/${tag}.json`;
    const lockFile = path.join(root, LOCK_FILE);
    const lock = readLock(lockFile);
    delete lock.entries[tag]?.['home.title'];
    writeLock(lockFile, lock);
    const fix = tag === 'fr' ? unrecordedAdvice(['home.title'], file) : deleteAdvice(['home.title'], file);
    // A merge can leave a value with no entry (an added key under -X ours), so a real language's refusal points at the recovery.
    expect(lines(runPreflight(root))).toEqual([
      `${file}: edited by hand (home.title); translate owns this file. | ${fix}`,
      ...(tag === 'fr' ? [recoveryLine(root)] : []),
    ]);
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

    /** What an earlier translate did with the mark: recorded the entry as manual and the file's hash. */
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

    // An earlier translate kept the mark and recorded the entry as manual.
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

  it('allows the manual entry a fixture was translated with (manual-entry fixture)', () => {
    const root = translatedFixture('manual-entry');
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toEqual({ message: 'Bonjour, {name} !', manual: true });
    expect(runCheck(root)).toEqual([]);
  });

  it('does not count a deleted surface as an edit: sync writes it again, and check reports it out of date', () => {
    const root = translatedFixture('web-only');
    rmSync(path.join(root, 'website/src/i18n/astro-i18n.ts'));
    expect(runPreflight(root)).toEqual([]);
    expect(lines(runCheck(root))).toEqual([
      'website/src/i18n/astro-i18n.ts: out of date: sync would write it differently. | run gco-i18n sync.',
    ]);
    expect(runSync(root).written).toEqual(['website/src/i18n/astro-i18n.ts']);
    expect(runCheck(root)).toEqual([]);
  });
});
