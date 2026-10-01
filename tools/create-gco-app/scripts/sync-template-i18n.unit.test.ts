import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PSEUDO_SENTINEL } from '@galanov-and-co/i18n/build';
import { afterEach, describe, expect, it } from 'vitest';

import { GENERATED, PACKAGE_ROOT, TEMPLATE_I18N, generateTemplateI18n, staleTemplateI18n } from './sync-template-i18n.js';

const TEMPLATE = path.join(PACKAGE_ROOT, TEMPLATE_I18N);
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

  it('writes every English key in both pseudo-locales, each marked, and a lock holding only their hashes', async () => {
    const files = await generateTemplateI18n(TEMPLATE);
    const en = JSON.parse(readFileSync(path.join(TEMPLATE, 'en.json'), 'utf8')) as Record<string, unknown>;
    for (const tag of ['en-XA', 'ar-XB']) {
      const catalog = JSON.parse(files[`${tag}.json`]!) as Record<string, string>;
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
      for (const value of Object.values(catalog)) expect(value.startsWith(PSEUDO_SENTINEL)).toBe(true);
    }
    const lock = JSON.parse(files['translate.lock']!) as { files: Record<string, string> };
    expect(Object.keys(lock.files).sort()).toEqual(['i18n/ar-XB.json', 'i18n/en-XA.json']);
  }, 60_000);
});
