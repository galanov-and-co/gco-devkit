import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PSEUDO_SENTINEL } from '@galanov-and-co/i18n/build';
import { catalogHash, parseLock, serializeLock, sourceHash, valueHash } from '@galanov-and-co/i18n-cli';
import type { Entry } from '@galanov-and-co/i18n-cli';
import { afterEach, describe, expect, it } from 'vitest';

import { GENERATED, PACKAGE_ROOT, TEMPLATE_I18N, checkTemplateI18n, generateTemplateI18n, staleTemplateI18n } from './sync-template-i18n.js';

const TEMPLATE = path.join(PACKAGE_ROOT, TEMPLATE_I18N);
const PSEUDO_CATALOGS = ['i18n/en-XA.json', 'i18n/ar-XB.json'];
const scratch: string[] = [];

function copyTemplate(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-test-'));
  scratch.push(dir);
  cpSync(TEMPLATE, dir, { recursive: true });
  return dir;
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the root template catalogs', () => {
  it('the checked-in pseudo-locale catalogs and lock are what translate writes from en.json', async () => {
    expect(await staleTemplateI18n(TEMPLATE)).toEqual([]);
  }, 60_000);

  it('goes red on an en.json edit without a re-run, naming every generated file', async () => {
    const dir = copyTemplate();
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
    const readEnglish = (dir: string): English =>
      JSON.parse(readFileSync(path.join(dir, 'en.json'), 'utf8')) as English;
    const readLock = (dir: string) =>
      parseLock(readFileSync(path.join(dir, 'translate.lock'), 'utf8'), 'translate.lock');
    const writeLock = (dir: string, lock: ReturnType<typeof readLock>): void =>
      writeFileSync(path.join(dir, 'translate.lock'), serializeLock(lock));

    /** Adds `tag` to `dir` as `lock import` leaves a translated language: a full catalog, its entries, signals and file hash. */
    function importLanguage(dir: string, tag: string): void {
      const en = readEnglish(dir);
      const catalog: Record<string, string> = {};
      const entries: Record<string, Entry> = {};
      for (const [key, english] of Object.entries(en)) {
        const copy = english.translate === false;
        catalog[key] = copy ? english.message : `${tag} ${english.message}`;
        entries[key] = {
          source: sourceHash(english as never),
          value: valueHash(catalog[key]),
          kind: copy ? 'copy' : 'model',
        };
      }
      writeFileSync(path.join(dir, `${tag}.json`), `${JSON.stringify(catalog, null, 2)}\n`);
      const lock = readLock(dir);
      lock.entries[tag] = entries;
      lock.languages[tag] = { keys: Object.keys(en).length - 2, failing: 0 };
      lock.files[`i18n/${tag}.json`] = catalogHash(catalog, entries);
      writeLock(dir, lock);
    }

    /** A copy of the template with `fr` imported. */
    function imported(): string {
      const dir = copyTemplate();
      importLanguage(dir, 'fr');
      return dir;
    }

    it('carries the imported entries, signals and catalog hash through a generate, and --check passes', async () => {
      const dir = imported();
      const before = readLock(dir);
      const lock = parseLock((await generateTemplateI18n(dir))['translate.lock']!, 'generated');
      expect(lock.entries['fr']).toEqual(before.entries['fr']);
      expect(lock.languages['fr']).toEqual(before.languages['fr']);
      expect(lock.files['i18n/fr.json']).toBe(before.files['i18n/fr.json']);
      expect(await checkTemplateI18n(dir)).toEqual([]);
    }, 60_000);

    it('fails --check on a catalog edited by hand and missing keys', async () => {
      const dir = imported();
      const catalog = JSON.parse(readFileSync(path.join(dir, 'fr.json'), 'utf8')) as Record<
        string,
        string
      >;
      const kept = Object.keys(catalog)[0]!;
      writeFileSync(
        path.join(dir, 'fr.json'),
        `${JSON.stringify({ [kept]: 'edited by hand' }, null, 2)}\n`,
      );
      const problems = await checkTemplateI18n(dir);
      expect(problems.join('\n')).toMatch(/fr: .*fr\.json lacks 20 English key\(s\)/);
      expect(problems.join('\n')).toMatch(/fr: .*not the catalog .*records/);
      expect(problems.join('\n')).toContain(`fr: ${kept} is not the value`);
    }, 60_000);

    it('fails --check, and refuses to write, when a catalog is gone and the lock keeps its entries', async () => {
      const dir = imported();
      rmSync(path.join(dir, 'fr.json'));
      expect((await checkTemplateI18n(dir)).join('\n')).toMatch(/fr: .*fr\.json is missing/);
      await expect(generateTemplateI18n(dir)).rejects.toThrow(
        /nothing was written[\s\S]*fr\.json is missing[\s\S]*remove entries\.fr/,
      );
    }, 60_000);

    it('fails --check on a catalog with no lock entries', async () => {
      const dir = imported();
      cpSync(path.join(dir, 'fr.json'), path.join(dir, 'de.json'));
      expect((await checkTemplateI18n(dir)).join('\n')).toMatch(/de: .*de\.json has no entries/);
    }, 60_000);

    it('fails --check, and refuses to write, on a language the registry excludes', async () => {
      const dir = imported();
      importLanguage(dir, 'aii');
      expect((await checkTemplateI18n(dir)).join('\n')).toMatch(
        /aii: not a language the registry lets a product ship/,
      );
      await expect(generateTemplateI18n(dir)).rejects.toThrow(
        /aii: not a language the registry lets a product ship/,
      );
      // The same language with its catalog removed and the lock left as it was.
      rmSync(path.join(dir, 'aii.json'));
      expect((await checkTemplateI18n(dir)).join('\n')).toMatch(
        /aii: not a language the registry lets a product ship/,
      );
    }, 60_000);

    it('fails --check on a translatable English key edited and synced: the translation is of the old English', async () => {
      const dir = imported();
      const en = readEnglish(dir);
      en['web.home.tagline']!.message = 'Your site is ready.';
      writeFileSync(path.join(dir, 'en.json'), `${JSON.stringify(en, null, 2)}\n`);
      for (const [file, content] of Object.entries(await generateTemplateI18n(dir)))
        writeFileSync(path.join(dir, file), content);
      expect(await staleTemplateI18n(dir)).toEqual([]);
      expect(await checkTemplateI18n(dir)).toEqual([
        expect.stringMatching(/^fr: web\.home\.tagline was written for another English message/),
      ]);
    }, 60_000);

    it('fails --check on a `translate: false` key that is not a copy of the English', async () => {
      const dir = imported();
      const en = readEnglish(dir);
      const catalog = JSON.parse(readFileSync(path.join(dir, 'fr.json'), 'utf8')) as Record<
        string,
        string
      >;
      catalog['app.home.apiCaption'] = 'API : {apiBaseUrl}';
      writeFileSync(path.join(dir, 'fr.json'), `${JSON.stringify(catalog, null, 2)}\n`);
      const lock = readLock(dir);
      lock.entries['fr']!['app.home.apiCaption'] = {
        source: sourceHash(en['app.home.apiCaption'] as never),
        value: valueHash(catalog['app.home.apiCaption']),
        kind: 'model',
      };
      lock.files['i18n/fr.json'] = catalogHash(catalog, lock.entries['fr']);
      writeLock(dir, lock);
      expect(await checkTemplateI18n(dir)).toEqual([
        expect.stringMatching(
          /^fr: app\.home\.apiCaption is "translate": false in en\.json and is not a copy/,
        ),
      ]);
    }, 60_000);

    it('fails --check on a language over the qualification threshold', async () => {
      const dir = imported();
      const lock = readLock(dir);
      lock.languages['fr'] = {
        keys: 19,
        failing: 0,
        verdict: { value: 'cannot', row: 'max-intelligence', provider: 'claude', model: 'fable' },
      } as never;
      writeLock(dir, lock);
      expect(await checkTemplateI18n(dir)).toEqual([
        expect.stringMatching(/^fr: over the qualification threshold/),
      ]);
    }, 60_000);

    it('fails --check on a ledger and on the hash of a file the template does not carry, and a write drops both', async () => {
      const dir = imported();
      const lock = readLock(dir);
      lock.ledger['some-go-ahead'] = { calls: 3, outputTokens: 10, log: [] };
      lock.files['frontend/web/src/i18n/locales.ts'] = 'DDDDDDDDDDDDDDDD';
      lock.files['i18n/resolved-sets.json'] = 'EEEEEEEEEEEEEEEE';
      writeLock(dir, lock);
      const problems = (await checkTemplateI18n(dir)).join('\n');
      expect(problems).toMatch(/holds a go-ahead ledger \(some-go-ahead\)/);
      expect(problems).toMatch(/holds the hash of 2 file\(s\) the template does not carry/);
      const written = parseLock((await generateTemplateI18n(dir))['translate.lock']!, 'generated');
      expect(written.ledger).toEqual({});
      expect(Object.keys(written.files).sort()).toEqual([
        'i18n/ar-XB.json',
        'i18n/en-XA.json',
        'i18n/fr.json',
      ]);
    }, 60_000);

    it('says how to recover from a lock that does not parse', async () => {
      const dir = imported();
      writeFileSync(path.join(dir, 'translate.lock'), '<<<<<<< HEAD\n{}\n');
      await expect(checkTemplateI18n(dir)).rejects.toThrow(
        /not JSON[\s\S]*Resolve the conflict[\s\S]*pnpm sync:template-i18n[\s\S]*lock import/,
      );
      await expect(generateTemplateI18n(dir)).rejects.toThrow(/Resolve the conflict/);
    }, 60_000);

    it('still fails --check on a tampered pseudo-locale entry', async () => {
      const dir = imported();
      const lock = readLock(dir);
      const entry = lock.entries['en-XA']!['web.home.tagline']!;
      lock.entries['en-XA']!['web.home.tagline'] = { ...entry, value: 'tampered0000000a' };
      writeLock(dir, lock);
      expect(await staleTemplateI18n(dir)).toEqual(['translate.lock']);
      expect(await checkTemplateI18n(dir)).toEqual([
        expect.stringContaining('stale translate.lock'),
      ]);
    }, 60_000);

    it('still fails --check on a stale pseudo-locale catalog hash', async () => {
      const dir = imported();
      const lock = readLock(dir);
      lock.files['i18n/en-XA.json'] = 'stale00000000000';
      writeLock(dir, lock);
      expect(await staleTemplateI18n(dir)).toEqual(['translate.lock']);
    }, 60_000);
  });
});
