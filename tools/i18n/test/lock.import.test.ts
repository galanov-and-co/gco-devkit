import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { canonical, readLock, writeLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import { importLock } from '../src/lock/import.js';
import { copyFixture, lines, read, readJson, runCheck, runPreflight, runSync, translatedFixture, write, writeJson } from './helpers.js';
import { fill } from './fill.js';

const LOCK = 'i18n/translate.lock';
const PSEUDO = ['en-XA', 'ar-XB'];
const IMPORTED = ['fr', 'ru'];
const cell = { model: 'fake-1', provider: 'fake', row: 'balanced' };

/** The target's pseudo-locale state: entries, signals and catalog hashes. */
const pseudoState = (lock: Lock): string =>
  canonical(PSEUDO.map((tag) => [lock.entries[tag], lock.languages[tag], lock.files[`i18n/${tag}.json`]]));

/**
 * Phase 12 step 10's flow on the fixtures: the web+mobile+Worker product's lock and its non-English, non-pseudo
 * catalogs merged into the web-only product, whose own lock and pseudo-locales were written from a different en.json.
 */
function flow(): { source: string; target: string; before: Lock } {
  const source = translatedFixture('web-mobile-worker', {
    languages: {
      fr: { keys: 8, failing: 0, verdict: { ...cell, value: 'native' } },
      'en-XA': { keys: 8, failing: 0, verdict: { ...cell, value: 'usable' } },
    },
  });
  const sourceLock = readLock(path.join(source, LOCK));
  sourceLock.ledger['go-ahead-source'] = { calls: 2, outputTokens: 100 };
  writeLock(path.join(source, LOCK), sourceLock);

  const target = copyFixture('web-only');
  runSync(target);
  fill(target, { only: PSEUDO, languages: { 'en-XA': { keys: 6, failing: 0, verdict: { ...cell, value: 'native' } } } });
  const targetLock = readLock(path.join(target, LOCK));
  targetLock.ledger['go-ahead-target'] = { calls: 1, outputTokens: 10 };
  writeLock(path.join(target, LOCK), targetLock);
  for (const tag of IMPORTED) copyFileSync(path.join(source, `i18n/${tag}.json`), path.join(target, `i18n/${tag}.json`));
  return { source, target, before: readLock(path.join(target, LOCK)) };
}

describe('lock import (step 9)', () => {
  it('check reports no hand-edit refusal after the catalogs are copied and the lock imported', () => {
    const { source, target } = flow();
    importLock(path.join(source, LOCK), path.join(target, LOCK));
    expect(lines(runCheck(target)).filter((l) => l.includes('edited by hand'))).toEqual([]);
  });

  it("merges entries, signals and the imported catalogs' hashes; drops the ledger and every other owned-file hash", () => {
    const { source, target, before } = flow();
    const result = importLock(path.join(source, LOCK), path.join(target, LOCK));
    const src = readLock(path.join(source, LOCK));
    const after = readLock(path.join(target, LOCK));
    expect(result.written).toBe(true);
    expect(result.changed).toEqual(IMPORTED.flatMap((tag) => Object.keys(src.entries[tag] ?? {}).sort().map((k) => `${tag} ${k}`)));
    for (const tag of IMPORTED) {
      expect(after.entries[tag]).toEqual(src.entries[tag]);
      expect(after.files[`i18n/${tag}.json`]).toBe(src.files[`i18n/${tag}.json`]);
    }
    expect(after.languages['fr']).toEqual(src.languages['fr']);
    expect(after.ledger).toEqual(before.ledger);
    const kept = Object.keys(before.files).filter((f) => !IMPORTED.some((tag) => f === `i18n/${tag}.json`));
    for (const file of kept) expect(after.files[file]).toBe(before.files[file]);
    expect(Object.keys(after.files).filter((f) => f.startsWith('mobile/') || f.startsWith('workers/'))).toEqual([]);
  });

  it("leaves the target's en-XA and ar-XB entries, signals and catalog hashes unchanged", () => {
    const { source, target, before } = flow();
    // The two fixtures' en.json differ, so their pseudo-locales do.
    expect(read(source, 'i18n/en-XA.json')).not.toBe(read(target, 'i18n/en-XA.json'));
    expect(pseudoState(readLock(path.join(source, LOCK)))).not.toBe(pseudoState(before));
    importLock(path.join(source, LOCK), path.join(target, LOCK));
    expect(pseudoState(readLock(path.join(target, LOCK)))).toBe(pseudoState(before));
  });

  it('prints nothing and writes nothing on a re-import', () => {
    const { source, target } = flow();
    importLock(path.join(source, LOCK), path.join(target, LOCK));
    const bytes = read(target, LOCK);
    expect(importLock(path.join(source, LOCK), path.join(target, LOCK))).toEqual({ changed: [], written: false });
    expect(read(target, LOCK)).toBe(bytes);
  });

  it('refuses a copied catalog value edited without "manual", naming the file; restored, no refusal', () => {
    const { source, target } = flow();
    importLock(path.join(source, LOCK), path.join(target, LOCK));
    const original = read(target, 'i18n/fr.json');
    const catalog = readJson<Record<string, string>>(target, 'i18n/fr.json');
    catalog['home.title'] = 'Bienvenue sur Nightale';
    writeJson(target, 'i18n/fr.json', catalog);
    expect(lines(runPreflight(target))).toEqual([
      `i18n/fr.json: edited by hand (home.title); translate owns this file. | mark each edited value "manual": true, or restore the file (git checkout -- i18n/fr.json). After a merge, take i18n/translate.lock and every catalog but i18n/en.json from one side's pre-merge commit, HEAD^1 for yours or HEAD^2 for the other branch's (MERGE_HEAD before committing; never your branch's name) (git checkout <side> -- i18n/translate.lock i18n/<tag>.json …), then run gco-i18n sync and gco-i18n translate.`,
    ]);
    write(target, 'i18n/fr.json', original);
    expect(runPreflight(target)).toEqual([]);
  });

  it('control: importing the sync-owned hashes as well is caught by the hand-edit refusal', () => {
    const { source, target } = flow();
    const src = readLock(path.join(source, LOCK));
    const own = readLock(path.join(target, LOCK));
    const differing = Object.keys(src.files)
      .filter((file) => !IMPORTED.some((tag) => file === `i18n/${tag}.json`))
      .filter((file) => file in own.files && own.files[file] !== src.files[file])
      .sort();
    expect(differing.length).toBeGreaterThan(0);
    expect(differing).toEqual(expect.arrayContaining(['i18n/en-XA.json', 'i18n/resolved-sets.json']));
    // The defect the drop prevents: every owned-file hash copied.
    importLock(path.join(source, LOCK), path.join(target, LOCK));
    const broken = readLock(path.join(target, LOCK));
    Object.assign(broken.files, src.files);
    writeLock(path.join(target, LOCK), broken);
    const refused = runPreflight(target).filter((p) => p.problem.startsWith('edited by hand')).map((p) => p.file);
    // Every copied sync hash that differs is refused, and nothing else. A pseudo-locale's catalog still agrees with
    // its own entries, and the Owned row decides a catalog per key, never by its recorded hash.
    expect(refused.sort()).toEqual(differing.filter((file) => !/^i18n\/[^/]+\.json$/.test(file) || file === 'i18n/resolved-sets.json'));
  });

  it('refuses a missing --from, then a missing --into, naming the path; no file is created', () => {
    const { source, target } = flow();
    const missing = path.join(target, 'i18n/none.lock');
    expect(() => importLock(missing, path.join(target, LOCK))).toThrow(`${missing}: no such lock; lock import creates no file`);
    expect(() => importLock(path.join(source, LOCK), missing)).toThrow(`${missing}: no such lock; lock import creates no file`);
    expect(existsSync(missing)).toBe(false);
  });
});
