/**
 * The look-alike fold (src/translate/lookalikes.ts, decisions.md PD-137): Latin æ written for Ossetian's Cyrillic ӕ.
 * Step 10's template run left `os` with 17 of 19 keys disputed over that one letter.
 */
import path from 'node:path';

import { compileSource } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { FakeScript, ReviewRequest } from '../../src/translate/client.js';
import { foldLookalikes } from '../../src/translate/lookalikes.js';
import { translate } from '../../src/translate/run.js';
import { validate } from '../../src/translate/validate.js';
import { copyFixture, readJson, runSync } from '../helpers.js';
import { CELLS, fakeLid, tier3With } from './prompts.js';

/** A keep term with the Latin letter in it: the fold must leave it. */
const KEEP = ['Nightale', 'Færy'];

describe('the look-alike fold: the text', () => {
  const fold = (message: string, tag = 'os') => foldLookalikes(message, tag, KEEP);

  it("writes Latin æ and Æ in Ossetian literal text as Cyrillic ӕ and Ӕ, and counts the letters", () => {
    expect(fold('Æгас цу, {name}, дæ бон хорз!')).toEqual({ message: 'Ӕгас цу, {name}, дӕ бон хорз!', letters: 2 });
    expect(fold('{count, plural, one {# æ} other {# ӕ æ}}')).toEqual({ message: '{count, plural, one {# ӕ} other {# ӕ ӕ}}', letters: 2 });
    expect(fold('Ӕгас цу')).toEqual({ message: 'Ӕгас цу', letters: 0 });
  });

  // E2: each of these was rewritten, and then passed, when the fold ran on the raw ICU string. An email address the
  // script check exempts is ASCII (`\w`), so it cannot hold the letter.
  const untouched: [string, string, string][] = [
    ['a URL', 'кæс https://www.færøerne.dk/æ', 'кӕс https://www.færøerne.dk/æ'],
    ['a URL in capitals, as the script check exempts it', 'кæс HTTPS://FÆR.dk', 'кӕс HTTPS://FÆR.dk'],
    ['a placeholder name', 'дæ {næme}', 'дӕ {næme}'],
    ['a tag name', '<bæ>дæ</bæ>', '<bæ>дӕ</bæ>'],
    ['a select key', '{g, select, æ {дæ} other {Æ}}', '{g, select, æ {дӕ} other {Ӕ}}'],
    ['a keep term', 'Færy дæ, Færy', 'Færy дӕ, Færy'],
  ];
  for (const [name, message, expected] of untouched) {
    it(`leaves ${name} as written`, () => {
      expect(fold(message).message).toBe(expected);
    });
  }

  it('returns a message that is not valid ICU unchanged, for the validators to refuse', () => {
    expect(fold('дæ {')).toEqual({ message: 'дæ {', letters: 0 });
  });

  // E1: the fold was keyed by script, so every Cyrillic language took the letter; these alphabets have no ӕ.
  for (const tag of ['ru', 'uk', 'bg', 'kk', 'sr', 'mn', 'uz-Cyrl', 'da']) {
    it(`does nothing in ${tag}`, () => {
      expect(fold('Слово [æ] тест', tag)).toEqual({ message: 'Слово [æ] тест', letters: 0 });
    });
  }
});

const osProduct = (): string => tier3With('os', KEEP);

const run = (root: string, script: FakeScript, tag = 'os') => {
  const client = fakeClient({ keep: KEEP, ...script });
  return translate(root, { client, cells: CELLS, only: [tag], lid: fakeLid(tag) }).then((result) => ({ result, client }));
};
const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const os = (root: string) => readJson<Record<string, string>>(root, 'i18n/os.json');
const others = (item: { english: string }, request: { language: string }) => ({ message: fakeTranslation(item.english, request.language, KEEP) });

describe('the look-alike fold: the run', () => {
  it("writes the translator's Latin letter as Ossetian's own before review, leaves its keep term, and reports the count", async () => {
    const root = osProduct();
    const { result, client } = await run(root, { translate: (item, request) => (item.key === 'home.greeting' ? { message: 'Færy: æгас цу, {name}, дæ бон!' } : others(item, request)) });
    expect(result.languages['os']).toMatchObject({ failed: [], disputed: [], folded: 2 });
    expect(os(root)['home.greeting']).toBe('Færy: ӕгас цу, {name}, дӕ бон!');
    // The reviewer is shown the letter as written, so one review call passes the key.
    expect(client.requests.map((r) => r.kind)).toEqual(['translate', 'review']);
    expect((client.requests[1] as ReviewRequest).items.find((i) => i.key === 'home.greeting')?.translation).toBe('Færy: ӕгас цу, {name}, дӕ бон!');
    expect(lockOf(root).entries['os']?.['home.greeting']?.review).toMatchObject({ result: 'pass' });
  });

  it("writes a reviewer's correction the same way, and leaves its keep term", async () => {
    const root = osProduct();
    const { result, client } = await run(root, {
      review: (item, request) => (item.key === 'home.greeting' && request.items.length > 1 ? { key: item.key, result: 'corrected', message: 'Færy: æгас цу, {name}!', reason: 'warmer' } : { key: item.key, result: 'pass' }),
    });
    expect(os(root)['home.greeting']).toBe('Færy: ӕгас цу, {name}!');
    // Round 2 reviews the correction as it will be written.
    expect((client.requests[2] as ReviewRequest).items.map((i) => i.translation)).toEqual(['Færy: ӕгас цу, {name}!']);
    expect(lockOf(root).entries['os']?.['home.greeting']?.review).toMatchObject({ result: 'corrected', reason: 'warmer' });
    expect(result.languages['os']).toMatchObject({ disputed: [], folded: 1 });
  });

  it('takes a correction that only puts the Latin letter back as a pass: it reads as the text reviewed', async () => {
    const root = osProduct();
    const latin = 'Æгас цу, {name}!';
    const { result, client } = await run(root, {
      translate: (item, request) => (item.key === 'home.greeting' ? { message: latin } : others(item, request)),
      review: (item) => (item.key === 'home.greeting' ? { key: item.key, result: 'corrected', message: latin, reason: 'the Latin letter' } : { key: item.key, result: 'pass' }),
    });
    // No second round is spent on it, and it is not disputed.
    expect(client.requests.map((r) => r.kind)).toEqual(['translate', 'review']);
    expect(lockOf(root).entries['os']?.['home.greeting']?.review).toEqual(expect.objectContaining({ result: 'pass' }));
    expect(lockOf(root).entries['os']?.['home.greeting']?.review).not.toHaveProperty('reason');
    expect(result.languages['os']).toMatchObject({ disputed: [], folded: 2 });
    expect(os(root)['home.greeting']).toBe('Ӕгас цу, {name}!');
  });

  it('still refuses the same letter in a Cyrillic language whose alphabet has none', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const client = fakeClient({ keep: ['Nightale'], translate: (item, request) => (item.key === 'home.greeting' ? { message: 'Слово [æ] тест, {name}' } : { message: fakeTranslation(item.english, request.language, ['Nightale']) }) });
    const result = await translate(root, { client, cells: CELLS, only: ['ru'] });
    expect(result.languages['ru']?.failed).toEqual([{ key: 'home.greeting', reason: 'has "æ", which is not Cyrl script' }]);
    expect(result.languages['ru']).not.toHaveProperty('folded');
    expect(readJson<Record<string, string>>(root, 'i18n/ru.json')['home.greeting']).toBeUndefined();
  });

  it('folds nothing the script check would not refuse: every folded message above passes the validators', () => {
    const english = { message: 'Hello, {name}!', context: 'a greeting' };
    const source = compileSource({ k: english });
    const problems = (message: string) => validate(message, { key: 'k', tag: 'os', english, source, keep: KEEP });
    expect(problems('Færy: æгас цу, {name}!')).toEqual(['has "æ", which is not Cyrl script']);
    expect(problems(foldLookalikes('Færy: æгас цу, {name}! https://www.færøerne.dk/æ', 'os', KEEP).message)).toEqual([]);
  });
});
