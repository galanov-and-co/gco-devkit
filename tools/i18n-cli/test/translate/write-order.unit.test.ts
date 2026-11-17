/**
 * The order of `writeLanguage`'s renames (src/translate/write.ts): the lock first, then the catalog. A failure between
 * them leaves the lock recording the new catalog and the catalog's temporary in place, which `recover` completes.
 */
import type * as fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { catalogHash } from '../../src/lock/hash.js';
import { LOCK_FILE } from '../../src/product.js';
import { recover, writeLanguage } from '../../src/translate/write.js';
import { copyFixture, read, runSync } from '../helpers.js';

/** The catalog renames that should fail, by target path. */
const failing = new Set<string>();

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  const renameSync: typeof actual.renameSync = (from, to) => {
    if (failing.has(String(to))) throw Object.assign(new Error(`EIO: rename to ${String(to)} failed`), { code: 'EIO' });
    actual.renameSync(from, to);
  };
  return { ...actual, renameSync, default: { ...actual, renameSync } };
});

describe("writeLanguage's rename order", () => {
  it('renames the lock before the catalog, so a failed catalog rename leaves a lock recording it and its temporary', () => {
    const root = copyFixture('web-only');
    runSync(root);
    const lockFile = path.join(root, LOCK_FILE);
    const catalog = { 'home.title': 'Bienvenue' };
    const tracked = { lock: readLock(lockFile), base: read(root, LOCK_FILE) };
    const catalogFile = path.join(root, 'i18n/fr.json');
    const before = read(root, 'i18n/fr.json');
    failing.add(catalogFile);
    try {
      expect(() => writeLanguage(root, tracked, { tag: 'fr', catalog })).toThrow('EIO');
    } finally {
      failing.delete(catalogFile);
    }
    const lock = readLock(lockFile);
    expect(lock.files['i18n/fr.json']).toBe(catalogHash(catalog, lock.entries['fr']));
    expect(read(root, 'i18n/.fr.json.tmp')).toBe(`${JSON.stringify(catalog, null, 2)}\n`);
    expect(read(root, 'i18n/fr.json')).toBe(before);
    // The next run's recover completes the write.
    expect(recover(root)).toEqual(['i18n/fr.json']);
    expect(read(root, 'i18n/fr.json')).toBe(`${JSON.stringify(catalog, null, 2)}\n`);
  });
});
