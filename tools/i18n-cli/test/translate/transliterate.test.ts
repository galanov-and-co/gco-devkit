import path from 'node:path';

import { transliterate } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../../src/lock/format.js';
import type { Entry } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import { modeOf } from '../../src/translate/plan.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runSync, writeJson } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
type Catalog = Record<string, string>;

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

describe('translate: transliterated locales (PD-22)', () => {
  for (const [fixture, from, tag] of [
    ['transliterated', 'sr', 'sr-Latn'],
    ['tier3', 'uz', 'uz-Cyrl'],
  ] as const) {
    it(`${tag} is written from ${from}'s values by the table, never by a model, kind transliterated; check then passes for both`, async () => {
      const root = synced(fixture);
      const client = fakeClient({ keep: KEEP });
      await translate(root, { client, cells: CELLS, only: [from, tag] });
      expect(new Set(client.requests.map((r) => r.language))).toEqual(new Set([from]));
      const source = readJson<Catalog>(root, `i18n/${from}.json`);
      const derived = readJson<Catalog>(root, `i18n/${tag}.json`);
      const entries = lockOf(root).entries[tag] ?? {};
      for (const [key, value] of Object.entries(source)) {
        if (entries[key]?.kind === 'copy') continue;
        expect(derived[key]).toBe(transliterate(value, tag, { keep: KEEP }));
        expect(entries[key]).toMatchObject({ kind: 'transliterated' });
        expect(entries[key]?.review).toBeUndefined();
      }
      runSync(root);
      expect(lines(runCheck(root)).filter((l) => l.startsWith(`i18n/${from}.json`) || l.startsWith(`i18n/${tag}.json`))).toEqual([]);
    });
  }

  it('a changed source value rewrites only that key; an unchanged product makes no call and writes nothing', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const before = readJson<Catalog>(root, 'i18n/sr-Latn.json');
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['sr', 'sr-Latn'] });
    expect(client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`)).toEqual([
      'translate sr home.title',
      'review sr home.title',
    ]);
    const after = readJson<Catalog>(root, 'i18n/sr-Latn.json');
    expect(Object.keys(after).filter((key) => after[key] !== before[key])).toEqual(['home.title']);
    const again = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    expect(again.written).toEqual([]);
  });

  it('a run that covers the source writes the derived language too, whether or not `only` names it; one that covers the derived language alone calls no model', async () => {
    const root = synced('transliterated');
    const first = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    expect(first.written).toEqual(expect.arrayContaining(['i18n/sr.json', 'i18n/sr-Latn.json']));
    const source = readJson<Catalog>(root, 'i18n/sr.json');
    expect(readJson<Catalog>(root, 'i18n/sr-Latn.json')['home.title']).toBe(transliterate(source['home.title'] as string, 'sr-Latn', { keep: KEEP }));
    runSync(root);
    const ofBoth = (root: string) => lines(runCheck(root)).filter((l) => l.startsWith('i18n/sr.json') || l.startsWith('i18n/sr-Latn.json'));
    expect(ofBoth(root)).toEqual([]);

    // An English edit: the plain run on sr leaves no derived value behind.
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const alone = fakeClient({ keep: KEEP });
    const derivedOnly = await translate(root, { client: alone, cells: CELLS, only: ['sr-Latn'] });
    expect([alone.requests, Object.keys(derivedOnly.languages)]).toEqual([[], ['sr-Latn']]);
    const edited = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    expect(Object.keys(edited.languages)).toEqual(['sr', 'sr-Latn']);
    const after = readJson<Catalog>(root, 'i18n/sr.json');
    expect(readJson<Catalog>(root, 'i18n/sr-Latn.json')['home.title']).toBe(transliterate(after['home.title'] as string, 'sr-Latn', { keep: KEEP }));
    runSync(root);
    expect(ofBoth(root)).toEqual([]);
  });

  it('a value derived under another table is written again (a table change retranslates by hash)', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    const lock = lockOf(root);
    const entry = lock.entries['sr-Latn']?.['home.greeting'] as Entry;
    (lock.entries['sr-Latn'] as Record<string, Entry>)['home.greeting'] = { ...entry, derived: 'an-older-table' };
    writeLock(path.join(root, LOCK_FILE), lock);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['sr', 'sr-Latn'] });
    expect(client.requests).toEqual([]);
    expect(result.languages['sr-Latn']?.translated).toBe(1);
    expect(lockOf(root).entries['sr-Latn']?.['home.greeting']?.['derived']).toBe(entry['derived']);
  });

  it('is derived only from a language the product ships; otherwise a model writes it', () => {
    expect(modeOf('sr-Latn', ['en', 'sr', 'sr-Latn'])).toEqual({ mode: 'transliterated', from: 'sr' });
    expect(modeOf('sr-Latn', ['en', 'sr-Latn'])).toEqual({ mode: 'model' });
    expect(modeOf('uz-Cyrl', ['en', 'uz', 'uz-Cyrl'])).toEqual({ mode: 'transliterated', from: 'uz' });
  });
});
