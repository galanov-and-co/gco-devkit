import { spawn } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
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
import { CELLS, KEEP } from './prompts.js';

const PACKAGE = path.join(import.meta.dirname, '..', '..');
const WORKER = path.join(import.meta.dirname, 'workers', 'kill.ts');

/** Runs the kill worker on `root`, SIGKILLs it during call `hangAt`, and resolves once it is gone. */
function killDuring(root: string, hangAt: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', WORKER, root, String(hangAt)], { cwd: PACKAGE });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += String(chunk);
      if (out.includes(`hanging ${hangAt}`)) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk: Buffer) => void (err += String(chunk)));
    child.on('exit', (code, signal) => (signal === 'SIGKILL' ? resolve(out) : reject(new Error(`worker exited ${code}: ${out}${err}`))));
  });
}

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

    it('the catalog renamed, the lock not: the lock is renamed into place and the preflight accepts the catalog', async () => {
      const { root, lock, catalog } = await staged();
      writeFileSync(path.join(root, 'i18n/fr.json'), catalog);
      writeFileSync(path.join(root, 'i18n/.translate.lock.tmp'), lock);
      expect(runPreflight(root, 'translate').map((p) => p.file)).toContain('i18n/fr.json');
      expect(recover(root)).toEqual([LOCK_FILE]);
      expect(read(root, LOCK_FILE)).toBe(lock);
      expect(runPreflight(root, 'translate')).toEqual([]);
    });

    it('a lock temporary cut short is removed', async () => {
      const { root, lock } = await staged();
      writeFileSync(path.join(root, 'i18n/.translate.lock.tmp'), lock.slice(0, lock.length / 2));
      expect(recover(root)).toEqual(['i18n/.translate.lock.tmp']);
      expect(existsSync(path.join(root, 'i18n/.translate.lock.tmp'))).toBe(false);
    });

    it('a translate run recovers first', async () => {
      const { root, lock, catalog } = await staged();
      writeFileSync(path.join(root, 'i18n/fr.json'), catalog);
      writeFileSync(path.join(root, 'i18n/.translate.lock.tmp'), lock);
      const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
      expect(result.problems).toEqual([]);
      expect(result.recovered).toEqual([LOCK_FILE]);
    });
  });
});
