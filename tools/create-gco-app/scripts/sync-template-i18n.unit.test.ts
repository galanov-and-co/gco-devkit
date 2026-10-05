import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PSEUDO_SENTINEL } from '@galanov-and-co/i18n/build';
import { parseLock, serializeLock } from '@galanov-and-co/i18n-cli';
import { afterEach, describe, expect, it } from 'vitest';

import { GENERATED, PACKAGE_ROOT, TEMPLATE_I18N, generateTemplateI18n, staleTemplateI18n } from './sync-template-i18n.js';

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
    /** A copy of the template whose lock carries an imported `fr`: an entry, its signals and its catalog's hash. */
    function imported(): string {
      const dir = copyTemplate();
      const lock = parseLock(readFileSync(path.join(dir, 'translate.lock'), 'utf8'), 'translate.lock');
      lock.entries['fr'] = { 'web.home.tagline': { kind: 'model', source: 'AAAAAAAAAAAAAAAA', value: 'BBBBBBBBBBBBBBBB' } as never };
      lock.languages['fr'] = { keys: 1, failing: 0 };
      lock.files['i18n/fr.json'] = 'CCCCCCCCCCCCCCCC';
      writeFileSync(path.join(dir, 'translate.lock'), serializeLock(lock));
      return dir;
    }

    it('carries the imported entry, signals and catalog hash through a generate, and --check passes', async () => {
      const dir = imported();
      const lock = parseLock((await generateTemplateI18n(dir))['translate.lock']!, 'generated');
      expect(lock.entries['fr']).toEqual({ 'web.home.tagline': { kind: 'model', source: 'AAAAAAAAAAAAAAAA', value: 'BBBBBBBBBBBBBBBB' } });
      expect(lock.languages['fr']).toEqual({ keys: 1, failing: 0 });
      expect(lock.files['i18n/fr.json']).toBe('CCCCCCCCCCCCCCCC');
      expect(await staleTemplateI18n(dir)).toEqual([]);
    }, 60_000);

    it('still fails --check on a tampered pseudo-locale entry', async () => {
      const dir = imported();
      const lock = parseLock(readFileSync(path.join(dir, 'translate.lock'), 'utf8'), 'translate.lock');
      const entry = lock.entries['en-XA']!['web.home.tagline']!;
      lock.entries['en-XA']!['web.home.tagline'] = { ...entry, value: 'tampered0000000a' };
      writeFileSync(path.join(dir, 'translate.lock'), serializeLock(lock));
      expect(await staleTemplateI18n(dir)).toEqual(['translate.lock']);
    }, 60_000);

    it('still fails --check on a stale pseudo-locale catalog hash', async () => {
      const dir = imported();
      const lock = parseLock(readFileSync(path.join(dir, 'translate.lock'), 'utf8'), 'translate.lock');
      lock.files['i18n/en-XA.json'] = 'stale00000000000';
      writeFileSync(path.join(dir, 'translate.lock'), serializeLock(lock));
      expect(await staleTemplateI18n(dir)).toEqual(['translate.lock']);
    }, 60_000);
  });
});
