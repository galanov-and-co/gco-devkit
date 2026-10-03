import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { recover } from '../../src/translate/write.js';
import { readLock, serializeLock } from '../../src/lock/format.js';
import type { Entry } from '../../src/lock/format.js';
import { recordCatalog, valueHash } from '../../src/lock/hash.js';
import { copyFixture, read, readJson, runCheck, runPreflight, runSync } from '../helpers.js';
import { killDuring } from './killer.js';
import { CELLS, KEEP } from './prompts.js';

function synced(): string {
  const root = copyFixture('web-only');
  runSync(root);
  return root;
}

/** `check`'s problems other than the keys a finished run would still have to translate. */
const beyondMissing = (root: string) => runCheck(root).filter((p) => p.problem !== 'missing.');

describe('translate: atomic write and resume', () => {
  // Calls in order: 1 translate fr, 2 review fr, 3 translate ru, 4 review ru.
  it('killed during the second language\'s translate call: files are check-valid, and the resumed run translates only that language', async () => {
    const root = synced();
    await killDuring(root, 3);
    expect(runPreflight(root, 'translate')).toEqual([]);
    expect(beyondMissing(root).filter((p) => p.language !== 'en-XA' && p.language !== 'ar-XB')).toEqual([]);
    expect(runCheck(root).some((p) => p.language === 'ru' && p.problem === 'missing.')).toBe(true);
    const fr = read(root, 'i18n/fr.json');
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS });
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual(['translate ru', 'review ru']);
    expect(read(root, 'i18n/fr.json')).toBe(fr);
  });

  it('killed mid-batch, during a review: nothing of that batch is written, and the resumed run repeats it', async () => {
    const root = synced();
    await killDuring(root, 2);
    expect(runPreflight(root, 'translate')).toEqual([]);
    expect(Object.keys(readLock(path.join(root, LOCK_FILE)).entries['fr'] ?? {})).toEqual([]);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS });
    expect(client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual(['translate fr', 'review fr', 'translate ru', 'review ru']);
  });

  describe('recover: a kill between the writes', () => {
    /** A root whose fr is translated, and the next write of fr's catalog and the lock, as a kill would leave them staged. */
    async function staged(): Promise<{ root: string; lock: string; catalog: string }> {
      const root = synced();
      await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
      const lock = readLock(path.join(root, LOCK_FILE));
      const catalog = readJson<Record<string, string>>(root, 'i18n/fr.json');
      catalog['home.title'] = 'Bienvenue dans Nightale';
      const entries = lock.entries['fr'] as Record<string, Entry>;
      entries['home.title'] = { ...(entries['home.title'] as Entry), value: valueHash('Bienvenue dans Nightale') };
      recordCatalog(lock, 'fr', catalog);
      return { root, lock: serializeLock(lock), catalog: `${JSON.stringify(catalog, null, 2)}\n` };
    }
    const temporaries = (root: string) => readdirSync(path.join(root, 'i18n')).filter((n) => n.endsWith('.tmp'));

    it('both temporaries present: no rename happened, both are removed and the files are untouched', async () => {
      const { root, lock, catalog } = await staged();
      const before = read(root, LOCK_FILE);
      writeFileSync(path.join(root, 'i18n/.fr.json.tmp'), catalog);
      writeFileSync(path.join(root, 'i18n/.translate.lock.tmp'), lock);
      expect(recover(root).sort()).toEqual(['i18n/.fr.json.tmp', 'i18n/.translate.lock.tmp']);
      expect(temporaries(root)).toEqual([]);
      expect(read(root, LOCK_FILE)).toBe(before);
      expect(runPreflight(root, 'translate')).toEqual([]);
    });

    it('the lock renamed, the catalog not: the catalog the lock records is renamed into place', async () => {
      const { root, lock, catalog } = await staged();
      writeFileSync(path.join(root, LOCK_FILE), lock);
      writeFileSync(path.join(root, 'i18n/.fr.json.tmp'), catalog);
      expect(runPreflight(root, 'translate').map((p) => p.file)).toContain('i18n/fr.json');
      expect(recover(root)).toEqual(['i18n/fr.json']);
      expect(read(root, 'i18n/fr.json')).toBe(catalog);
      expect(read(root, LOCK_FILE)).toBe(lock);
      expect(temporaries(root)).toEqual([]);
      expect(runPreflight(root, 'translate')).toEqual([]);
    });

    it('a catalog temporary the lock does not record, or one cut short, is removed', async () => {
      const { root, catalog } = await staged();
      const before = read(root, 'i18n/fr.json');
      writeFileSync(path.join(root, 'i18n/.fr.json.tmp'), catalog);
      writeFileSync(path.join(root, 'i18n/.ru.json.tmp'), catalog.slice(0, catalog.length / 2));
      expect(recover(root).sort()).toEqual(['i18n/.fr.json.tmp', 'i18n/.ru.json.tmp']);
      expect(read(root, 'i18n/fr.json')).toBe(before);
      expect(temporaries(root)).toEqual([]);
    });

    it('a lock temporary is removed, never renamed over a lock a sync wrote since (gco-devkit#719 review)', async () => {
      const { root } = await staged();
      // A lock-only write (the ledger before a call), staged, then the run killed before the rename.
      const killed = readLock(path.join(root, LOCK_FILE));
      killed.ledger['owner-go'] = { calls: 1, outputTokens: 100, log: [] } as never;
      writeFileSync(path.join(root, 'i18n/.translate.lock.tmp'), serializeLock(killed));
      // A sync, meanwhile, after a new key: it records new hashes for the sync outputs.
      const en = readJson<Record<string, unknown>>(root, 'i18n/en.json');
      writeFileSync(path.join(root, 'i18n/en.json'), `${JSON.stringify({ ...en, 'home.added': { message: 'Added', context: 'A key added.' } }, null, 2)}\n`);
      runSync(root);
      const synced = read(root, LOCK_FILE);
      const touched = recover(root);
      expect(read(root, LOCK_FILE)).toBe(synced);
      expect(touched).toEqual(['i18n/.translate.lock.tmp']);
      expect(temporaries(root)).toEqual([]);
    });

    it('a translate run recovers first', async () => {
      const { root, lock, catalog } = await staged();
      writeFileSync(path.join(root, LOCK_FILE), lock);
      writeFileSync(path.join(root, 'i18n/.fr.json.tmp'), catalog);
      const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      expect(result.problems).toEqual([]);
      expect(result.recovered).toEqual(['i18n/fr.json']);
    });
  });
});
