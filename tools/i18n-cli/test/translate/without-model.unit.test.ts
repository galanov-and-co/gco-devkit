import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { translateCommand, TRANSLATE_USAGE } from '../../src/cli/translate.js';
import type { TranslateDeps } from '../../src/cli/translate.js';
import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { copyFixture, lines, read, readJson, runCheck, runSync, translatedFixture, translateWrite, writeJson } from '../helpers.js';

type English = Record<string, Record<string, unknown> & { message: string }>;

const GO_AHEAD = 'gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>';

/** Dependencies that fail the test when the run reaches the agent, a login, language-ID or GitHub. */
function deps() {
  const out: string[] = [];
  const err: string[] = [];
  const refuse = (what: string) => () => {
    throw new Error(`a run without a model reached ${what}`);
  };
  const injected: TranslateDeps = {
    ready: refuse('the agent'),
    client: refuse('the client'),
    models: refuse('the routing table'),
    lid: refuse('language-ID'),
    github: refuse('GitHub'),
    now: () => new Date('2026-09-30T12:00:00Z'),
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
  };
  return { injected, out: () => out.join(''), err: () => err.join('') };
}

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const editEnglish = (root: string, key: string, message: string): void => {
  const en = readJson<English>(root, 'i18n/en.json');
  en[key]!.message = message;
  writeJson(root, 'i18n/en.json', en);
};
const synced = (fixture: string): string => {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
};

describe('gco-i18n translate --max-calls 0', () => {
  it('writes the pseudo-locales, names the texts that need a model and exits 1, with no go-ahead', async () => {
    const root = synced('web-only');
    const { injected, out, err } = deps();
    const french = read(root, 'i18n/fr.json');
    expect(await translateCommand(['--max-calls', '0', '--root', root], injected)).toBe(1);
    expect(out()).toMatch(/^i18n translate: 0 calls, 0 output tokens, \d+ files written\n/);
    expect(err()).toMatch(/^gco-i18n: these texts need a model, and --max-calls 0 calls none; everything else is written:\n {2}fr: home\.title, home\.greeting, library\.count, legal\.terms, seo\.home\.title\n {2}ru: home\.title, home\.greeting, library\.count, legal\.terms, seo\.home\.title\n {2}fix: run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>\.\n$/);
    expect(read(root, 'i18n/fr.json')).toBe(french);
    const left = lines(runCheck(root));
    expect(left.filter((line) => !/^i18n\/(fr|ru)\.json /.test(line))).toEqual([]);
    expect(left.filter((line) => !line.endsWith(`| run ${GO_AHEAD}.`))).toEqual([]);
    expect(lockOf(root).ledger).toEqual({});
  });

  it('exits 0 when no text needs a model, and copies a changed translate: false text', async () => {
    const root = translatedFixture('web-only');
    editEnglish(root, 'brand.name', 'Nightale Stories');
    const { injected, err } = deps();
    expect(await translateCommand(['--max-calls', '0', '--root', root], injected)).toBe(0);
    expect(err()).toBe('');
    expect(['fr', 'ru', 'en-XA', 'ar-XB'].map((tag) => readJson(root, `i18n/${tag}.json`)['brand.name'])).toEqual(Array(4).fill('Nightale Stories'));
    runSync(root);
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('takes a go-ahead and its token cap, and records no spend for it', async () => {
    const root = translatedFixture('web-only');
    const { injected } = deps();
    expect(await translateCommand(['--go-ahead', 'owner.a', '--max-calls', '0', '--max-output-tokens', '1000', '--root', root], injected)).toBe(0);
    expect(lockOf(root).ledger).toEqual({});
  });

  it.each([
    ['no --max-calls', ['--go-ahead', 'a', '--max-output-tokens', '1']],
    ['a malformed go-ahead', ['--go-ahead', 'a b', '--max-calls', '0']],
    ['a token cap of 0', ['--max-calls', '0', '--max-output-tokens', '0']],
    ['a cap of 1 without a go-ahead', ['--max-calls', '1', '--max-output-tokens', '1']],
    ['a cap written 00', ['--max-calls', '00']],
  ])('refuses %s as wrong usage', async (_name, argv) => {
    const { injected, err } = deps();
    expect(await translateCommand(argv, injected)).toBe(2);
    expect(err()).toBe(TRANSLATE_USAGE);
  });

  it('names a disputed or a named key it was asked to translate again, and keeps its value', async () => {
    const root = translatedFixture('web-only');
    const before = read(root, 'i18n/fr.json');
    const { injected, err } = deps();
    expect(await translateCommand(['--max-calls', '0', '--only', 'fr', '--keys', 'home.title', '--root', root], injected)).toBe(1);
    expect(err()).toContain(`  fr: home.title\n  fix: run ${GO_AHEAD}, with the other flags of this run.\n`);
    expect(read(root, 'i18n/fr.json')).toBe(before);
  });

  it('needs no language identifier for a Tier 2–3 language with work to do', async () => {
    const { injected, err } = deps();
    expect(await translateCommand(['--max-calls', '0', '--root', synced('tier3')], injected)).toBe(1);
    expect(err()).toContain('these texts need a model');
  });

  it('transliterates from the source value there is, as the fix of check says', async () => {
    const root = translatedFixture('transliterated', { kinds: { 'sr-Latn': 'transliterated' } });
    translateWrite(root, 'sr', 'home.title', 'Добро дошли назад у Nightale');
    expect(lines(runCheck(root))).toEqual([expect.stringMatching(/^i18n\/sr-Latn\.json home\.title: stale: .+ \| run gco-i18n translate --max-calls 0\.$/)]);
    const { injected } = deps();
    expect(await translateCommand(['--max-calls', '0', '--root', root], injected)).toBe(0);
    expect(readJson(root, 'i18n/sr-Latn.json')['home.title']).toBe('Dobro došli nazad u Nightale');
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('leaves a transliterated value whose source needs a model, and check names the go-ahead run for both', async () => {
    const root = translatedFixture('transliterated', { kinds: { 'sr-Latn': 'transliterated' } });
    editEnglish(root, 'home.title', 'Welcome back to Nightale');
    const before = read(root, 'i18n/sr-Latn.json');
    const { injected, err } = deps();
    expect(await translateCommand(['--max-calls', '0', '--root', root], injected)).toBe(1);
    expect(err()).toContain('  sr: home.title\n');
    expect(read(root, 'i18n/sr-Latn.json')).toBe(before);
    runSync(root);
    const STALE = `home.title: stale: the English, its context or its limits changed. | run ${GO_AHEAD}.`;
    expect(lines(runCheck(root)).filter((line) => line.includes('/sr'))).toEqual([`i18n/sr.json ${STALE}`, `i18n/sr-Latn.json ${STALE}`]);
  });

  it('puts right an invalid pseudo-locale value by the fix check names', async () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'en-XA', 'home.greeting', 'Uryyb, {nom}!');
    const file = 'i18n/en-XA.json';
    expect(lines(runCheck(root))[0]).toMatch(/\| delete it from i18n\/en-XA\.json, then run gco-i18n translate --max-calls 0\.$/);
    const { 'home.greeting': dropped, ...rest } = readJson(root, file);
    expect(dropped).toBeDefined();
    writeJson(root, file, rest);
    const { injected } = deps();
    expect(await translateCommand(['--max-calls', '0', '--root', root], injected)).toBe(0);
    expect(lines(runCheck(root))).toEqual([]);
  });
});
