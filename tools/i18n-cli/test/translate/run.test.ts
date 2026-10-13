import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { estimate, outputRatio } from '../../src/translate/batch.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { ReviewRequest, TranslateRequest } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runSync, writeJson } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';
import { DEFAULT_ROW } from '../../src/translate/route.js';

function synced(fixture = 'web-only'): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));

describe('translate: translate, validate, review', () => {
  it('translates each model language in one call, reviews it in another, and records both cells', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS });
    expect(result.problems).toEqual([]);
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual([
      'translate fr',
      'review fr',
      'translate ru',
      'review ru',
    ]);
    expect(result.calls).toBe(4);
    const fr = readJson<Record<string, string>>(root, 'i18n/fr.json');
    expect(fr['home.greeting']).toBe(fakeTranslation('Hello, {name}!', 'fr'));
    const entry = lockOf(root).entries['fr']?.['home.greeting'];
    expect(entry).toMatchObject({
      kind: 'model',
      translator: { row: DEFAULT_ROW, provider: 'claude', model: 'opus' },
      review: { row: DEFAULT_ROW, provider: 'codex', model: 'gpt-6.1-sol', result: 'pass' },
    });
    expect(result.written).toEqual([
      'i18n/ar-XB.json',
      'i18n/en-XA.json',
      'i18n/fr.json',
      'i18n/ru.json',
      LOCK_FILE,
    ]);
  });

  const defects: [string, string, string][] = [
    ['wrong placeholders', 'home.greeting', 'Bonjour, {nom} !'],
    ['English text', 'seo.home.title', 'Bedtime stories for every night'],
    ['a dropped keep term', 'home.title', 'Bienvenue'],
    ['invalid ICU', 'library.count', '{count, plural, other {# histoires}'],
    ['over maxLength', 'home.title', `Bienvenue dans Nightale, ${'très '.repeat(10)}`],
  ];
  for (const [name, key, bad] of defects) {
    it(`a translation with ${name} that the reviewer passes is not written, and is reported`, async () => {
      const root = synced();
      const client = fakeClient({
        keep: KEEP,
        translate: (item, request) => ({
          message:
            request.language === 'fr' && item.key === key
              ? bad
              : fakeTranslation(item.english, request.language, KEEP),
        }),
      });
      const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
      expect(readJson<Record<string, string>>(root, 'i18n/fr.json')[key]).toBeUndefined();
      expect(lockOf(root).entries['fr']?.[key]).toBeUndefined();
      expect(result.languages['fr']?.failed.map((f) => f.key)).toEqual([key]);
      // Round 2 re-reviews the failing key alone, with the validator's finding as its note.
      const second = client.requests[2] as ReviewRequest;
      expect(second.items.map((i) => [i.key, i.note !== undefined])).toEqual([[key, true]]);
    });
  }

  it('a correction that passes the validators is reviewed once more, and a pass then records it corrected', async () => {
    const root = synced();
    const fixed = 'Bonjour à toi, {name} !';
    const client = fakeClient({
      keep: KEEP,
      review: (item, request) =>
        item.key === 'home.greeting' && request.items.length > 1
          ? { key: item.key, result: 'corrected', message: fixed, reason: 'warmer' }
          : { key: item.key, result: 'pass' },
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests.map((r) => r.kind)).toEqual(['translate', 'review', 'review']);
    expect(readJson<Record<string, string>>(root, 'i18n/fr.json')['home.greeting']).toBe(fixed);
    expect(lockOf(root).entries['fr']?.['home.greeting']?.review).toMatchObject({
      result: 'corrected',
      reason: 'warmer',
    });
    expect(result.languages['fr']?.disputed).toEqual([]);
  });

  it('a key the reviewer corrects twice is written with its best version, disputed with the reason', async () => {
    const root = synced();
    let n = 0;
    const client = fakeClient({
      keep: KEEP,
      review: (item) =>
        item.key === 'home.greeting'
          ? {
              key: item.key,
              result: 'corrected',
              message: `Salut ${++n}, {name} !`,
              reason: `try ${n}`,
            }
          : { key: item.key, result: 'pass' },
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(readJson<Record<string, string>>(root, 'i18n/fr.json')['home.greeting']).toBe(
      'Salut 2, {name} !',
    );
    expect(lockOf(root).entries['fr']?.['home.greeting']?.review).toMatchObject({
      result: 'disputed',
      reason: 'try 2',
    });
    expect(result.languages['fr']?.disputed).toEqual([{ key: 'home.greeting', reason: 'try 2' }]);
  });

  it('a disputed key is left alone by a later run, and translated again by one that asks (--retry-disputed); passing, it is disputed no more', async () => {
    const root = synced();
    let n = 0;
    const disputing = fakeClient({
      keep: KEEP,
      review: (item) =>
        item.key === 'home.greeting'
          ? {
              key: item.key,
              result: 'corrected',
              message: `Salut ${++n}, {name} !`,
              reason: `try ${n}`,
            }
          : { key: item.key, result: 'pass' },
    });
    await translate(root, { client: disputing, cells: CELLS, only: ['fr'] });
    expect(lockOf(root).languages['fr']?.disputed?.count).toBe(1);
    const routine = fakeClient({ keep: KEEP });
    expect(
      (await translate(root, { client: routine, cells: CELLS, only: ['fr'] })).problems,
    ).toEqual([]);
    expect(routine.requests).toEqual([]);
    expect(lockOf(root).entries['fr']?.['home.greeting']?.review).toMatchObject({
      result: 'disputed',
    });
    const asked = fakeClient({ keep: KEEP });
    const result = await translate(root, {
      client: asked,
      cells: CELLS,
      only: ['fr'],
      retryDisputed: true,
    });
    // The preflight accepts a product holding a disputed entry, and only that key is asked again.
    expect(result.problems).toEqual([]);
    expect(asked.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`)).toEqual([
      'translate home.greeting',
      'review home.greeting',
    ]);
    expect(readJson<Record<string, string>>(root, 'i18n/fr.json')['home.greeting']).toBe(
      fakeTranslation('Hello, {name}!', 'fr'),
    );
    expect(lockOf(root).entries['fr']?.['home.greeting']?.review).toEqual({
      row: DEFAULT_ROW,
      provider: 'codex',
      model: 'gpt-6.1-sol',
      result: 'pass',
    });
    expect(lockOf(root).languages['fr']?.disputed?.count).toBe(0);
    expect(result.languages['fr']).toMatchObject({ translated: 1, disputed: [] });
  });

  it('the batch verdict is the lower of translator and reviewer (PD-15)', async () => {
    const root = synced();
    const client = fakeClient({
      keep: KEEP,
      verdict: (r) =>
        r.kind === 'review' ? { value: 'usable', reason: 'stiff' } : { value: 'native' },
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(result.languages['fr']?.verdict).toEqual({ value: 'usable', reason: 'stiff' });
  });

  it('batches by the output budget: a fake refusing any call estimated over it is never refused (PD-17)', async () => {
    const root = synced();
    const budget = 30;
    const client = fakeClient({
      keep: KEEP,
      fail: (request) =>
        request.kind === 'translate' &&
        (request as TranslateRequest).items.reduce(
          (n, i) => n + estimate(i.english, outputRatio(request.language)),
          0,
        ) > budget,
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'], budget });
    const translates = client.requests.filter((r) => r.kind === 'translate');
    expect(translates.length).toBeGreaterThan(1);
    expect(result.languages['fr']?.translated).toBe(5);
  });

  it('a second run makes no call', async () => {
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    const again = fakeClient({ keep: KEEP });
    const result = await translate(root, { client: again, cells: CELLS });
    expect(again.requests).toEqual([]);
    expect(result.written).toEqual([]);
  });

  it('writes a key no review round reached with no review record, so check reports it unreviewed', async () => {
    // gco-devkit#665: such a key was recorded disputed under the reviewer's cell, a review that never ran.
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    expect(lines(runCheck(root))).toEqual([]);
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, rounds: 0 });
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual([
      'translate fr',
      'translate ru',
    ]);
    expect(result.languages['fr']).toMatchObject({ translated: 1, disputed: [] });
    const entries = lockOf(root).entries['fr'];
    expect(entries?.['home.title']).toMatchObject({
      kind: 'model',
      translator: { provider: 'claude' },
    });
    expect(entries?.['home.title']?.review).toBeUndefined();
    expect(entries?.['home.greeting']?.review).toMatchObject({ result: 'pass' });
    expect(lines(runCheck(root))).toEqual(
      ['fr', 'ru'].map(
        (tag) =>
          `i18n/${tag}.json home.title: unreviewed: a model translation with no review record. | run gco-i18n translate.`,
      ),
    );
  });
});
