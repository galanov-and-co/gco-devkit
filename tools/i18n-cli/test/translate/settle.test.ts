import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../../src/lock/format.js';
import { valueHash } from '../../src/lock/hash.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import type { TranslateRequest } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, readJson, runCheck, runSync, translatedFixture, writeJson } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
type Catalog = Record<string, string | { message: string; manual?: boolean }>;
type English = Record<string, { message: string }>;

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

const translatedKeys = (requests: readonly { kind: string }[]): string[] =>
  requests.filter((r): r is TranslateRequest => r.kind === 'translate').flatMap((r) => r.items.map((i) => i.key));

describe('translate: manual, keep, translate:false', () => {
  it('a translate:false key is copied, recorded as a copy, and never sent to a model', async () => {
    const root = synced('web-only');
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS });
    for (const tag of ['fr', 'ru', 'en-XA', 'ar-XB']) {
      expect(readJson<Catalog>(root, `i18n/${tag}.json`)['brand.name']).toBe('Nightale');
      expect(lockOf(root).entries[tag]?.['brand.name']).toMatchObject({ kind: 'copy', value: valueHash('Nightale') });
    }
    expect(translatedKeys(client.requests)).not.toContain('brand.name');
  });

  it('a manual value is kept, recorded manual with its English hash, and neither translated nor reviewed', async () => {
    const root = synced('manual-entry');
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toEqual({ message: 'Bonjour, {name} !', manual: true });
    expect(lockOf(root).entries['fr']?.['home.greeting']).toMatchObject({ kind: 'manual', value: valueHash('Bonjour, {name} !') });
    expect(client.requests.flatMap((r) => r.items.map((i) => i.key))).not.toContain('home.greeting');
    expect(result.languages['fr']?.manual).toEqual([]);
    // Recorded once: a second run makes no call and writes nothing.
    const again = fakeClient({ keep: KEEP });
    expect((await translate(root, { client: again, cells: CELLS, only: ['fr'] })).written).toEqual([]);
    expect(again.requests).toEqual([]);
  });

  it('when a manual value\'s English changes, it is translated with the manual text as reference and becomes a plain string', async () => {
    const root = translatedFixture('manual-entry');
    const en = readJson<English>(root, 'i18n/en.json');
    (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['fr'] });
    const request = client.requests[0] as TranslateRequest;
    expect(request.items.map((i) => [i.key, i.reference])).toEqual([['home.greeting', 'Bonjour, {name} !']]);
    expect(request.prompt).toContain('A native speaker wrote this for the previous English');
    expect(typeof readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toBe('string');
    expect(lockOf(root).entries['fr']?.['home.greeting']).toMatchObject({ kind: 'model', review: { result: 'pass' } });
  });

  it('a manual value replaced by a model answer of the same text is written, not unchanged: the catalog loses the manual mark', async () => {
    const root = translatedFixture('manual-entry');
    const en = readJson<English>(root, 'i18n/en.json');
    (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP, translate: () => ({ message: 'Bonjour, {name} !' }) });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toBe('Bonjour, {name} !');
    expect(result.languages['fr']).toMatchObject({ translated: 1 });
    expect(result.languages['fr']?.unchanged).toBeUndefined();
  });

  it('a manual value the validators reject is kept and reported, not overwritten', async () => {
    const root = copyFixture('manual-entry');
    writeJson(root, 'i18n/fr.json', { 'home.greeting': { message: 'Bonjour, {nom} !', manual: true }, 'brand.name': 'Nightale' });
    runSync(root);
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    expect(result.languages['fr']?.manual.map((m) => m.key)).toEqual(['home.greeting']);
    expect(result.languages['fr']?.manual[0]?.reason).toMatch(/^the manual value /);
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toEqual({ message: 'Bonjour, {nom} !', manual: true });
  });

  it('a key English dropped is removed from the catalog and the lock', async () => {
    const root = translatedFixture('web-only');
    const en = readJson<English>(root, 'i18n/en.json');
    delete en['seo.home.title'];
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS });
    expect(client.requests).toEqual([]);
    for (const tag of ['fr', 'ru']) {
      expect(readJson<Catalog>(root, `i18n/${tag}.json`)['seo.home.title']).toBeUndefined();
      expect(lockOf(root).entries[tag]?.['seo.home.title']).toBeUndefined();
    }
  });

  it('a manual value whose key English dropped is removed from the catalog and the lock', async () => {
    const root = translatedFixture('manual-entry');
    expect(lockOf(root).entries['fr']?.['home.greeting']).toMatchObject({ kind: 'manual' });
    const en = readJson<English>(root, 'i18n/en.json');
    delete en['home.greeting'];
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests).toEqual([]);
    expect(readJson<Catalog>(root, 'i18n/fr.json')['home.greeting']).toBeUndefined();
    expect(lockOf(root).entries['fr']?.['home.greeting']).toBeUndefined();
    // The entry gone, no later run finds the key again.
    expect((await translate(root, { client, cells: CELLS, only: ['fr'] })).written).toEqual([]);
  });

  it('a lock entry for a key neither English nor the catalog has is removed by the next run, at no model call', async () => {
    const root = translatedFixture('web-only');
    const file = path.join(root, 'i18n/translate.lock');
    const lock = readLock(file);
    const entries = lock.entries['fr'] ?? {};
    entries['old.key'] = structuredClone(entries['home.title'] as (typeof entries)[string]);
    writeLock(file, lock);
    // check and sync leave it: neither reads an entry no catalog key points at.
    expect(runCheck(root)).toEqual([]);
    runSync(root);
    expect(lockOf(root).entries['fr']?.['old.key']).toBeDefined();
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS });
    expect(client.requests).toEqual([]);
    expect(result.written).toContain('i18n/translate.lock');
    expect(lockOf(root).entries['fr']?.['old.key']).toBeUndefined();
    expect(lockOf(root).entries['fr']?.['home.title']).toBeDefined();
    expect(runCheck(root)).toEqual([]);
  });

  it('keep terms reach the brief and stay in every written translation', async () => {
    const root = synced('web-only');
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['ru'] });
    expect(client.requests[0]?.prompt).toContain('# Keep');
    expect(readJson<Catalog>(root, 'i18n/ru.json')['home.title']).toContain('Nightale');
  });
});
