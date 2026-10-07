import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PSEUDO_SENTINEL } from '@galanov-and-co/i18n/build';
import { catalogHash, parseLock, serializeLock, sourceHash, valueHash } from '@galanov-and-co/i18n-cli';
import type { Entry } from '@galanov-and-co/i18n-cli';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AUTHORED,
  GENERATED,
  PACKAGE_ROOT,
  TEMPLATE_I18N,
  buildTemplateI18n,
  checkTemplateI18n,
  generateTemplateI18n,
  staleTemplateI18n,
} from './sync-template-i18n.js';

const TEMPLATE = path.join(PACKAGE_ROOT, TEMPLATE_I18N);
const PSEUDO_CATALOGS = ['i18n/en-XA.json', 'i18n/ar-XB.json'];
const scratch: string[] = [];

/**
 * A template of the authored files and what a generate writes from them: the two pseudo-locales, no translated
 * language. Never a copy of what the template holds, so that no test below depends on which languages that is.
 */
async function copyTemplate(): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-test-'));
  scratch.push(dir);
  for (const file of AUTHORED) cpSync(path.join(TEMPLATE, file), path.join(dir, file));
  for (const [file, content] of Object.entries(await generateTemplateI18n(dir))) writeFileSync(path.join(dir, file), content);
  return dir;
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the root template catalogs', () => {
  // `sync:template-i18n:check` itself is in `quality:local` only; this is the same check, in the pull request's tests.
  it('the checked-in catalogs and lock pass sync:template-i18n:check: pseudo-locales generated, translated languages sound', async () => {
    expect(await checkTemplateI18n(TEMPLATE)).toEqual([]);
  }, 60_000);

  it('goes red on an en.json edit without a re-run, naming every generated file', async () => {
    const dir = await copyTemplate();
    const en = JSON.parse(readFileSync(path.join(dir, 'en.json'), 'utf8')) as Record<string, { message: string }>;
    (en['web.home.tagline'] as { message: string }).message = 'Your site is ready.';
    writeFileSync(path.join(dir, 'en.json'), `${JSON.stringify(en, null, 2)}\n`);
    expect(await staleTemplateI18n(dir)).toEqual([...GENERATED]);
  }, 60_000);

  it('writes every English key in both pseudo-locales, each marked or, for a `translate: false` key, the English itself, and a lock whose other hashes are the committed ones', async () => {
    const files = await generateTemplateI18n(TEMPLATE);
    const en = JSON.parse(readFileSync(path.join(TEMPLATE, 'en.json'), 'utf8')) as Record<string, { message: string; translate?: boolean }>;
    const copied = Object.keys(en).filter((key) => en[key]?.translate === false);
    expect(copied).toEqual(['seo.home.description', 'app.home.apiCaption']);
    for (const tag of ['en-XA', 'ar-XB']) {
      const catalog = JSON.parse(files[`${tag}.json`]!) as Record<string, string>;
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
      for (const [key, value] of Object.entries(catalog)) {
        if (copied.includes(key)) expect(value, key).toBe(en[key]?.message);
        else expect(value.startsWith(PSEUDO_SENTINEL), key).toBe(true);
      }
    }
    const lock = parseLock(files['translate.lock']!, 'generated');
    const committed = parseLock(readFileSync(path.join(TEMPLATE, 'translate.lock'), 'utf8'), 'committed');
    const others = (hashes: Record<string, string>): Record<string, string> =>
      Object.fromEntries(Object.entries(hashes).filter(([file]) => !PSEUDO_CATALOGS.includes(file)));
    expect(Object.keys(lock.files).filter((file) => PSEUDO_CATALOGS.includes(file)).sort()).toEqual([...PSEUDO_CATALOGS].sort());
    expect(others(lock.files)).toEqual(others(committed.files));
  }, 60_000);

  describe('a lock that `gco-i18n lock import` merged model languages into', () => {
    type English = Record<string, { message: string; context?: string; translate?: boolean }>;
    type Catalog = Record<string, unknown>;
    const readEnglish = (dir: string): English => JSON.parse(readFileSync(path.join(dir, 'en.json'), 'utf8')) as English;
    const readCatalog = (dir: string, tag: string): Catalog => JSON.parse(readFileSync(path.join(dir, `${tag}.json`), 'utf8')) as Catalog;
    const writeJson = (dir: string, name: string, value: unknown): void => writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
    const readLock = (dir: string) => parseLock(readFileSync(path.join(dir, 'translate.lock'), 'utf8'), 'translate.lock');
    const writeLock = (dir: string, lock: ReturnType<typeof readLock>): void => writeFileSync(path.join(dir, 'translate.lock'), serializeLock(lock));
    const CELL = { row: 'default', provider: 'claude', model: 'fake' } as const;
    const check = async (dir: string): Promise<string> => (await checkTemplateI18n(dir)).join('\n');

    /** Adds `tag` to `dir` as `lock import` leaves a translated language: a full catalog, reviewed entries, signals and file hash. */
    function importLanguage(dir: string, tag: string): void {
      const en = readEnglish(dir);
      const catalog: Record<string, string> = {};
      const entries: Record<string, Entry> = {};
      for (const [key, english] of Object.entries(en)) {
        const copy = english.translate === false;
        catalog[key] = copy ? english.message : `${english.message} (${tag})`;
        const hashes = { source: sourceHash(english as never), value: valueHash(catalog[key]) };
        entries[key] = copy ? { ...hashes, kind: 'copy' } : { ...hashes, kind: 'model', translator: CELL, review: { ...CELL, result: 'pass' } };
      }
      writeJson(dir, tag, catalog);
      const lock = readLock(dir);
      lock.entries[tag] = entries;
      lock.languages[tag] = { keys: Object.keys(en).length - 2, failing: 0 };
      lock.files[`i18n/${tag}.json`] = catalogHash(catalog, entries);
      writeLock(dir, lock);
    }

    /** Rewrites one value of `tag` and its entry, so that the catalog, the entry and the file hash still agree. */
    function rewrite(dir: string, tag: string, key: string, value: string, entry: Partial<Entry> = {}): void {
      const catalog = readCatalog(dir, tag) as Record<string, string>;
      catalog[key] = value;
      writeJson(dir, tag, catalog);
      const lock = readLock(dir);
      lock.entries[tag]![key] = { ...lock.entries[tag]![key]!, value: valueHash(value), ...entry };
      lock.files[`i18n/${tag}.json`] = catalogHash(catalog, lock.entries[tag]);
      writeLock(dir, lock);
    }

    /** A copy of the template with `fr` imported. */
    async function imported(): Promise<string> {
      const dir = await copyTemplate();
      importLanguage(dir, 'fr');
      return dir;
    }

    // `ace` is a Tier 3 language: the scratch product ships the whole registry, not the scaffold default's Tier 1.
    it('passes a sound Tier 1 and a sound Tier 3 language, and a generate carries their entries, signals and catalog hashes', async () => {
      const dir = await imported();
      importLanguage(dir, 'ace');
      const before = readLock(dir);
      const lock = parseLock((await generateTemplateI18n(dir))['translate.lock']!, 'generated');
      for (const tag of ['fr', 'ace']) {
        expect(lock.entries[tag]).toEqual(before.entries[tag]);
        expect(lock.languages[tag]).toEqual(before.languages[tag]);
        expect(lock.files[`i18n/${tag}.json`]).toBe(before.files[`i18n/${tag}.json`]);
      }
      expect(await checkTemplateI18n(dir)).toEqual([]);
    }, 60_000);

    it('heads the tool\'s report with how a template is repaired', async () => {
      const dir = await imported();
      writeJson(dir, 'fr', { ...readCatalog(dir, 'fr'), 'web.home.tagline': 'edited by hand' });
      const problems = await checkTemplateI18n(dir);
      const head = problems.findIndex((problem) => problem.includes('gco-i18n check refuses the template as a product'));
      expect(problems[head]).toMatch(/translate there, copy the catalogs and run gco-i18n lock import/);
      expect(problems[head + 1]).toContain('i18n/fr.json');
    }, 60_000);

    it('fails --check on a catalog edited by hand and missing keys', async () => {
      const dir = await imported();
      const kept = Object.keys(readCatalog(dir, 'fr'))[0]!;
      writeJson(dir, 'fr', { [kept]: 'edited by hand' });
      const problems = await check(dir);
      expect(problems).toMatch(/i18n\/fr\.json\n\s+edited by hand \(/);
      expect(problems).toContain(kept);
      expect(problems).toContain('fr: templates/root/i18n/translate.lock records another file hash for it');
    }, 60_000);

    it('fails --check on a recorded file hash that is not the catalog\'s, and on none', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      lock.files['i18n/fr.json'] = 'stale00000000000';
      writeLock(dir, lock);
      expect(await checkTemplateI18n(dir)).toEqual([expect.stringMatching(/^fr: .*records another file hash for it/)]);
      delete lock.files['i18n/fr.json'];
      writeLock(dir, lock);
      expect(await checkTemplateI18n(dir)).toEqual([expect.stringMatching(/^fr: .*records no file hash for it/)]);
    }, 60_000);

    it('fails --check, and refuses to write, when a catalog is gone and the lock keeps its entries', async () => {
      const dir = await imported();
      rmSync(path.join(dir, 'fr.json'));
      expect(await check(dir)).toMatch(/^fr: .*fr\.json is missing/);
      await expect(generateTemplateI18n(dir)).rejects.toThrow(/nothing was written[\s\S]*fr\.json is missing[\s\S]*remove entries\.fr/);
    }, 60_000);

    it('fails --check on a catalog with no lock entries, and on one whose entries are an empty object', async () => {
      const dir = await imported();
      cpSync(path.join(dir, 'fr.json'), path.join(dir, 'de.json'));
      expect(await check(dir)).toMatch(/i18n\/de\.json {2}web\.home\.tagline\n\s+stale: not recorded in translate\.lock/);
      const lock = readLock(dir);
      lock.entries['de'] = {};
      lock.files['i18n/de.json'] = catalogHash(readCatalog(dir, 'de') as never, {});
      writeLock(dir, lock);
      expect(await check(dir)).toMatch(/i18n\/de\.json/);
    }, 60_000);

    it('fails --check on a catalog value with no lock entry', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      delete lock.entries['fr']!['web.home.tagline'];
      writeLock(dir, lock);
      expect(await check(dir)).toMatch(/i18n\/fr\.json[\s\S]*web\.home\.tagline/);
    }, 60_000);

    it('fails --check on a catalog key English does not have', async () => {
      const dir = await imported();
      rewrite(dir, 'fr', 'web.home.gone', 'Disparu', { source: 'gone000000000000', kind: 'model', translator: CELL, review: { ...CELL, result: 'pass' } });
      expect(await check(dir)).toMatch(/i18n\/fr\.json {2}web\.home\.gone\n\s+is not in i18n\/en\.json/);
    }, 60_000);

    it('fails --check, and refuses to write, on a language the registry excludes, and reports it once', async () => {
      const dir = await imported();
      importLanguage(dir, 'aii');
      const problems = await checkTemplateI18n(dir);
      // The refusal alone: the scratch product leaves `aii` out, so the tool reports nothing of it, and `fr` is sound.
      expect(problems).toEqual([expect.stringMatching(/^aii: not a language the registry has/)]);
      await expect(generateTemplateI18n(dir)).rejects.toThrow(/aii: not a language the registry has/);
      // The same language with its catalog removed and the lock left as it was.
      rmSync(path.join(dir, 'aii.json'));
      expect(await checkTemplateI18n(dir)).toEqual([expect.stringMatching(/^aii: not a language the registry has/)]);
    }, 60_000);

    it('fails --check on a translatable English key edited and synced: the translation is of the old English', async () => {
      const dir = await imported();
      const en = readEnglish(dir);
      en['web.home.tagline']!.message = 'Your site is ready.';
      writeJson(dir, 'en', en);
      for (const [file, content] of Object.entries(await generateTemplateI18n(dir))) writeFileSync(path.join(dir, file), content);
      expect(await staleTemplateI18n(dir)).toEqual([]);
      const problems = await check(dir);
      expect(problems).toMatch(/i18n\/fr\.json {2}web\.home\.tagline\n\s+stale: the English, its context or its limits changed/);
      expect(problems).toMatch(/i18n: 1 problem,/);
    }, 60_000);

    it('fails --check on a `translate: false` key that is not the English', async () => {
      const dir = await imported();
      rewrite(dir, 'fr', 'app.home.apiCaption', 'API : {apiBaseUrl}', { kind: 'model', translator: CELL, review: { ...CELL, result: 'pass' } });
      const problems = await check(dir);
      expect(problems).toMatch(/app\.home\.apiCaption\n\s+invalid: translate is false, so it must equal the English/);
      expect(problems).toMatch(/i18n: 1 problem,/);
    }, 60_000);

    it('fails --check on a copy of the English once its key is translatable: the flag removed after the import', async () => {
      const dir = await imported();
      const en = readEnglish(dir);
      delete en['app.home.apiCaption']!.translate;
      writeJson(dir, 'en', en);
      for (const [file, content] of Object.entries(await generateTemplateI18n(dir))) writeFileSync(path.join(dir, file), content);
      expect(await staleTemplateI18n(dir)).toEqual([]);
      expect(await check(dir)).toMatch(/i18n\/fr\.json {2}app\.home\.apiCaption\n\s+invalid: identical to the English/);
    }, 60_000);

    it('fails --check on a model translation with no review record', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      const unreviewed: Record<string, unknown> = { ...lock.entries['fr']!['web.home.tagline']! };
      delete unreviewed['review'];
      lock.entries['fr']!['web.home.tagline'] = unreviewed as Entry;
      writeLock(dir, lock);
      const problems = await check(dir);
      expect(problems).toMatch(/i18n\/fr\.json {2}web\.home\.tagline\n\s+unreviewed/);
      expect(problems).toMatch(/i18n: 1 problem,/);
    }, 60_000);

    it('fails --check on an empty value recorded as written', async () => {
      const dir = await imported();
      rewrite(dir, 'fr', 'web.home.tagline', '');
      expect(await check(dir)).toMatch(/i18n\/fr\.json {2}web\.home\.tagline\n\s+empty/);
    }, 60_000);

    it('fails --check on a language over the qualification threshold', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      lock.languages['fr'] = { keys: 19, failing: 0, verdict: { value: 'cannot', row: 'max-intelligence', provider: 'claude', model: 'fable' } } as never;
      writeLock(dir, lock);
      expect(await check(dir)).toMatch(/i18n\/fr\.json\n\s+over the qualification threshold/);
    }, 60_000);

    it('leaves a catalog that is no catalog to the tool, which names the file; does not throw, and reports nothing else of it', async () => {
      const refused = /gco-i18n check refuses the template as a product/;
      const cases: [unknown, RegExp][] = [
        [null, /i18n: 1 problem,[^\n]*\n\n {2}i18n\/fr\.json\n\s+must be a JSON object of messages/],
        [{ 'web.home.tagline': null }, /i18n: 1 problem,[^\n]*\n\n {2}i18n\/fr\.json {2}web\.home\.tagline\n\s+is not a message/],
        [{ 'web.home.tagline': 7 }, /i18n: 1 problem,[^\n]*\n\n {2}i18n\/fr\.json {2}web\.home\.tagline\n\s+is not a message/],
      ];
      for (const [broken, expected] of cases) {
        const dir = await imported();
        writeJson(dir, 'fr', broken === null ? null : { ...readCatalog(dir, 'fr'), ...broken });
        expect(await checkTemplateI18n(dir), JSON.stringify(broken)).toEqual([expect.stringMatching(refused), expect.stringMatching(expected)]);
      }
      const dir = await imported();
      writeFileSync(path.join(dir, 'fr.json'), '{ "web.home.tagline": ');
      expect(await checkTemplateI18n(dir)).toEqual([
        expect.stringMatching(refused),
        expect.stringMatching(/i18n: 1 problem,[^\n]*\n\n {2}i18n\/fr\.json\n\s+not valid JSON/),
      ]);
    }, 60_000);

    it.each([
      ['an empty array', []],
      ['an array holding a value marked manual', [{ manual: true }]],
      ['a number', 7],
      ['a string', 'x'],
    ])('says nothing of its own of a catalog whose top level is %s: the tool\'s report of the file is all there is', async (_, top) => {
      const dir = await imported();
      writeJson(dir, 'fr', top);
      expect(await checkTemplateI18n(dir)).toEqual([
        expect.stringMatching(/gco-i18n check refuses the template as a product/),
        expect.stringMatching(/i18n: 1 problem,[^\n]*\n\n {2}i18n\/fr\.json\n\s+must be a JSON object of messages/),
      ]);
    }, 60_000);

    it('judges no other language while one catalog is no catalog: the preflight\'s report is all there is', async () => {
      const dir = await imported();
      importLanguage(dir, 'ace');
      const lock = readLock(dir);
      lock.languages['ace'] = { keys: 19, failing: 0, verdict: { value: 'cannot', row: 'max-intelligence', provider: 'claude', model: 'fable' } } as never;
      writeLock(dir, lock);
      expect(await check(dir)).toMatch(/i18n\/ace\.json\n\s+over the qualification threshold/);
      writeJson(dir, 'fr', { ...readCatalog(dir, 'fr'), 'web.home.tagline': null });
      const problems = await checkTemplateI18n(dir);
      expect(problems).toEqual([
        expect.stringMatching(/gco-i18n check refuses the template as a product/),
        expect.stringMatching(/i18n: 1 problem,[^\n]*\n\n {2}i18n\/fr\.json {2}web\.home\.tagline\n\s+is not a message/),
      ]);
      expect(problems.join('\n')).not.toContain('ace');
    }, 60_000);

    it('reports a value marked "manual": true with no message as hand-edited, before the tool reads it', async () => {
      const dir = await imported();
      writeJson(dir, 'fr', { ...readCatalog(dir, 'fr'), 'web.home.tagline': { manual: true } });
      expect(await checkTemplateI18n(dir)).toEqual([expect.stringMatching(/^fr: .*fr\.json holds 1 value\(s\) marked "manual": true \(web\.home\.tagline\)/)]);
    }, 60_000);

    it('fails --check on a value marked "manual": true, which the tool accepts in a product: a template ships no hand-edited value', async () => {
      const dir = await imported();
      writeJson(dir, 'fr', { ...readCatalog(dir, 'fr'), 'web.home.tagline': { message: 'Corrigé à la main', manual: true } });
      expect(await checkTemplateI18n(dir)).toEqual([expect.stringMatching(/^fr: .*fr\.json holds 1 value\(s\) marked "manual": true \(web\.home\.tagline\)/)]);
    }, 60_000);

    it('says, above the tool\'s report, that a template catalog is never edited and how a language is dropped', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      lock.languages['fr'] = { keys: 19, failing: 0, verdict: { value: 'cannot', row: 'max-intelligence', provider: 'claude', model: 'fable' } } as never;
      writeLock(dir, lock);
      const [head] = await checkTemplateI18n(dir);
      expect(head).toMatch(/never edited in the template/);
      expect(head).toMatch(/dropped by removing templates\/root\/i18n\/<tag>\.json and entries\.<tag>, languages\.<tag> and files\["i18n\/<tag>\.json"\]/);
      expect(head).toMatch(/Every other repair goes through the translation scaffold/);
    }, 60_000);

    // One leftover alone is enough: a write would carry signals along, and nothing else reports a lone hash.
    it.each(['entries', 'languages', 'files'] as const)('fails --check on a removed language of which only its lock %s are left', async (left) => {
      const dir = await imported();
      rmSync(path.join(dir, 'fr.json'));
      const lock = readLock(dir);
      if (left !== 'entries') delete lock.entries['fr'];
      if (left !== 'languages') delete lock.languages['fr'];
      if (left !== 'files') delete lock.files['i18n/fr.json'];
      writeLock(dir, lock);
      expect(await checkTemplateI18n(dir)).toEqual([expect.stringMatching(/^fr: .*fr\.json is missing/)]);
    }, 60_000);

    it('reports a file named i18n.json as a language the registry does not have, and still checks the rest', async () => {
      // In a directory named `i18n`, as the template's is: the name the stray file's tag shares.
      const parent = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-test-'));
      scratch.push(parent);
      const dir = path.join(parent, 'i18n');
      cpSync(await imported(), dir, { recursive: true });
      writeJson(dir, 'i18n', {});
      writeJson(dir, 'fr', { ...readCatalog(dir, 'fr'), 'web.home.tagline': 'edited by hand' });
      const problems = await check(dir);
      expect(problems).toMatch(/^i18n: not a language the registry has/);
      expect(problems).toMatch(/i18n\/fr\.json\n\s+edited by hand \(web\.home\.tagline\)/);
    }, 60_000);

    it('fails --check on a ledger and on the hash of a file the template does not carry; a write drops both and says so', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      lock.ledger['some-go-ahead'] = { calls: 3, outputTokens: 10, log: [] };
      lock.files['frontend/web/src/i18n/locales.ts'] = 'DDDDDDDDDDDDDDDD';
      lock.files['i18n/resolved-sets.json'] = 'EEEEEEEEEEEEEEEE';
      writeLock(dir, lock);
      const problems = await check(dir);
      expect(problems).toMatch(/holds a go-ahead ledger \(some-go-ahead\)/);
      expect(problems).toMatch(/holds the hash of 2 file\(s\) the template does not carry/);
      const { files, dropped } = await buildTemplateI18n(dir);
      const written = parseLock(files['translate.lock']!, 'generated');
      expect(written.ledger).toEqual({});
      expect(Object.keys(written.files).sort()).toEqual(['i18n/ar-XB.json', 'i18n/en-XA.json', 'i18n/fr.json']);
      expect(dropped).toEqual([
        expect.stringContaining('the go-ahead ledger (some-go-ahead)'),
        expect.stringMatching(/the hash of 2 file\(s\).*frontend\/web\/src\/i18n\/locales\.ts, i18n\/resolved-sets\.json/),
      ]);
    }, 60_000);

    it('a write says it drops the hash of a catalog with no lock entries, and nothing of a sound template', async () => {
      const dir = await imported();
      expect((await buildTemplateI18n(dir)).dropped).toEqual([]);
      cpSync(path.join(dir, 'fr.json'), path.join(dir, 'de.json'));
      const lock = readLock(dir);
      lock.files['i18n/de.json'] = lock.files['i18n/fr.json']!;
      writeLock(dir, lock);
      expect((await buildTemplateI18n(dir)).dropped).toEqual([expect.stringMatching(/the hash of 1 file\(s\).*i18n\/de\.json/)]);
    }, 60_000);

    it('says how to recover from a lock that does not parse', async () => {
      const dir = await imported();
      writeFileSync(path.join(dir, 'translate.lock'), '<<<<<<< HEAD\n{}\n');
      await expect(checkTemplateI18n(dir)).rejects.toThrow(/not JSON[\s\S]*Resolve the conflict[\s\S]*pnpm sync:template-i18n[\s\S]*lock import/);
      await expect(generateTemplateI18n(dir)).rejects.toThrow(/Resolve the conflict/);
    }, 60_000);

    it('still fails --check on a tampered pseudo-locale entry', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      const entry = lock.entries['en-XA']!['web.home.tagline']!;
      lock.entries['en-XA']!['web.home.tagline'] = { ...entry, value: 'tampered0000000a' };
      writeLock(dir, lock);
      expect(await staleTemplateI18n(dir)).toEqual(['translate.lock']);
      expect(await check(dir)).toContain('stale translate.lock');
    }, 60_000);

    it('still fails --check on a stale pseudo-locale catalog hash', async () => {
      const dir = await imported();
      const lock = readLock(dir);
      lock.files['i18n/en-XA.json'] = 'stale00000000000';
      writeLock(dir, lock);
      expect(await staleTemplateI18n(dir)).toEqual(['translate.lock']);
    }, 60_000);
  });
});
