/**
 * The lock's hold (src/lock/hold.ts) and the writes made under it (src/lock/shared.ts, src/atomic.ts): one writer at a
 * time, a dead holder's file recovered, a live or unprobeable one refused after the wait, and every write by rename.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createFile, replaceFile } from '../src/atomic.js';
import { emptyLock, readLock, serializeLock, writeLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import { holdFileOf, holding, takeHold } from '../src/lock/hold.js';
import { reconcile, updateLock } from '../src/lock/shared.js';
import type { Tracked } from '../src/lock/shared.js';
import { LOCK_FILE, SETS_FILE } from '../src/product.js';
import { fakeClient } from '../src/translate/client.js';
import { RUN_FILE, translate } from '../src/translate/run.js';
import { writeLanguage, writeLockFile } from '../src/translate/write.js';
import { copyFixture, readJson, runSync, writeJson } from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-hold-'));
  dirs.push(dir);
  return dir;
}

/** A pid that existed and has exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  return Number(child.stdout);
}

const holderFile = (lockFile: string, holder: { pid: number; host: string; token: string }): void =>
  writeFileSync(holdFileOf(lockFile), `${JSON.stringify(holder)}\n`);

const sample = (hash: string): Lock => ({ ...emptyLock(), files: { 'a/messages.d.ts': hash } });

describe('the hold', () => {
  it('is one process at a time, and is gone once released', () => {
    const file = path.join(scratch(), 'translate.lock');
    const hold = takeHold(file);
    expect(existsSync(holdFileOf(file))).toBe(true);
    expect(() => takeHold(file, { timeoutMs: 50 })).toThrow(`${holdFileOf(file)}: held by pid ${process.pid} on ${hostname()}`);
    hold.release();
    expect(existsSync(holdFileOf(file))).toBe(false);
    expect(holding(file, () => 'ran')).toBe('ran');
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it('is given up when the work throws', () => {
    const file = path.join(scratch(), 'translate.lock');
    expect(() =>
      holding(file, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it("recovers a dead holder's file on this host", () => {
    const file = path.join(scratch(), 'translate.lock');
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    expect(holding(file, () => readFileSync(holdFileOf(file), 'utf8'))).toContain(`"pid":${process.pid}`);
    expect(existsSync(holdFileOf(file))).toBe(false);
    expect(existsSync(`${holdFileOf(file)}.steal`)).toBe(false);
  });

  it("recovers a dead holder's file when a dead stealer's file is also left", () => {
    const file = path.join(scratch(), 'translate.lock');
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    writeFileSync(`${holdFileOf(file)}.steal`, JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead stealer' }));
    expect(holding(file, () => 'ran', { timeoutMs: 1000 })).toBe('ran');
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it("refuses after the wait, naming the file, when the holder is another host's or unreadable", () => {
    const file = path.join(scratch(), 'translate.lock');
    holderFile(file, { pid: deadPid(), host: `not-${hostname()}`, token: 'remote' });
    expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(`${holdFileOf(file)}: held by pid`);
    expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(`If no gco-i18n command runs, remove ${holdFileOf(file)} and run again.`);
    writeFileSync(holdFileOf(file), 'not json');
    expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(`${holdFileOf(file)}: held by an unreadable holder`);
    expect(readFileSync(holdFileOf(file), 'utf8')).toBe('not json');
  });

  it('keeps a scoped sync waiting while another process holds it', async () => {
    const root = copyFixture('web-mobile-worker');
    runSync(root);
    const en = readJson(root, 'i18n/en.json');
    writeJson(root, 'i18n/en.json', { ...en, 'home.added': { message: 'Added', context: 'A key added after the last sync.' } });
    const lockFile = path.join(root, LOCK_FILE);
    const before = readFileSync(lockFile, 'utf8');
    const hold = takeHold(lockFile);
    const child = spawn(process.execPath, [CLI, 'sync', '--component', 'web', '--root', root], { stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    // The child's other writes take well under this; its lock write must still be waiting.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(readFileSync(lockFile, 'utf8')).toBe(before);
    expect(child.exitCode).toBeNull();
    hold.release();
    expect(await exited).toBe(0);
    expect(readFileSync(lockFile, 'utf8')).not.toBe(before);
  });
});

describe('writes by rename', () => {
  it('replaces the lock file rather than writing into it', () => {
    const file = path.join(scratch(), 'translate.lock');
    writeLock(file, sample('one'));
    const inode = statSync(file).ino;
    expect(writeLock(file, sample('two'))).toBe(true);
    expect(statSync(file).ino).not.toBe(inode);
    expect(readLock(file)).toEqual(sample('two'));
    expect(writeLock(file, sample('two'))).toBe(false);
  });

  it("replaces sync's outputs and its lock rather than writing into them", () => {
    const root = copyFixture('web-mobile-worker');
    runSync(root);
    const spec = readJson<{ i18n: Record<string, unknown> }>(root, '.gco.spec.json');
    writeJson(root, '.gco.spec.json', { ...spec, i18n: { ...spec.i18n, omit: [...(spec.i18n['omit'] as string[]), 'fr'] } });
    const inodes = [SETS_FILE, LOCK_FILE].map((file) => statSync(path.join(root, file)).ino);
    const { written } = runSync(root);
    expect(written).toEqual(expect.arrayContaining([SETS_FILE, LOCK_FILE]));
    expect([SETS_FILE, LOCK_FILE].map((file) => statSync(path.join(root, file)).ino)).not.toEqual(expect.arrayContaining(inodes));
  });

  it('creates a file only when it is absent, and replaces only when the bytes differ', () => {
    const file = path.join(scratch(), 'fr.json');
    expect(createFile(file, '{}\n')).toBe(true);
    writeFileSync(file, '{"a":"b"}\n');
    expect(createFile(file, '{}\n')).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('{"a":"b"}\n');
    expect(replaceFile(file, '{"a":"b"}\n')).toBe(false);
    expect(replaceFile(file, '{}\n')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('{}\n');
  });
});

describe('updateLock', () => {
  it('applies the change to the lock on disk, not to a copy read before', () => {
    const file = path.join(scratch(), 'translate.lock');
    writeLock(file, { ...emptyLock(), files: { 'a/messages.d.ts': 'old a', 'b/messages.d.ts': 'old b' } });
    writeLock(file, { ...emptyLock(), files: { 'a/messages.d.ts': 'old a', 'b/messages.d.ts': 'new b' } });
    const { written } = updateLock(file, (lock) => {
      lock.files['a/messages.d.ts'] = 'new a';
    });
    expect(written).toBe(true);
    expect(readLock(file).files).toEqual({ 'a/messages.d.ts': 'new a', 'b/messages.d.ts': 'new b' });
  });
});

describe("translate's lock writes", () => {
  /** A run that read `lock` at its start. */
  const tracked = (lock: Lock): Tracked => ({ lock, base: serializeLock(lock) });

  it('fold in what another process wrote since, keeping their own changes', () => {
    const root = scratch();
    const file = path.join(root, LOCK_FILE);
    const start: Lock = {
      ...emptyLock(),
      entries: { fr: { a: { source: 's', value: 'v', kind: 'model' } } },
      files: { 'web/messages.d.ts': 'old web', 'api/messages.d.ts': 'old api' },
      ledger: { go: { calls: 1, outputTokens: 10 } },
    };
    mkdirSync(path.dirname(file));
    writeLock(file, start);
    const run = tracked(structuredClone(start));
    // A sync, meanwhile: a surface hash changed, one removed, one added.
    const synced = structuredClone(start);
    synced.files['web/messages.d.ts'] = 'new web';
    delete synced.files['api/messages.d.ts'];
    synced.files['i18n/resolved-sets.json'] = 'sets';
    writeLock(file, synced);
    // The run, meanwhile: a ledger call, an entry, a language's record.
    run.lock.ledger['go'] = { calls: 2, outputTokens: 20 };
    (run.lock.entries['fr'] as Record<string, unknown>)['b'] = { source: 's2', value: 'v2', kind: 'model' };
    run.lock.languages['fr'] = { keys: 2, failing: 0 };
    const frEntries = run.lock.entries['fr'];
    expect(writeLockFile(root, run)).toBe(true);
    const disk = readLock(file);
    expect(disk.files).toEqual({ 'web/messages.d.ts': 'new web', 'i18n/resolved-sets.json': 'sets' });
    expect(disk.ledger).toEqual({ go: { calls: 2, outputTokens: 20 } });
    expect(Object.keys(disk.entries['fr'] ?? {})).toEqual(['a', 'b']);
    expect(disk.languages).toEqual({ fr: { keys: 2, failing: 0 } });
    expect(run.lock).toEqual(disk);
    expect(run.lock.entries['fr']).toBe(frEntries);
    expect(run.base).toBe(readFileSync(file, 'utf8'));
  });

  it("keep the run's own record where both changed it", () => {
    const start: Lock = { ...emptyLock(), files: { 'i18n/fr.json': 'old' } };
    const run = tracked(structuredClone(start));
    run.lock.files['i18n/fr.json'] = 'mine';
    reconcile(run, serializeLock({ ...emptyLock(), files: { 'i18n/fr.json': 'theirs', other: 'x' } }));
    expect(run.lock.files).toEqual({ 'i18n/fr.json': 'mine', other: 'x' });
  });

  it('write a language and the lock under the hold, folding a concurrent change in', () => {
    const root = copyFixture('web-only');
    runSync(root);
    const file = path.join(root, LOCK_FILE);
    const run = tracked(readLock(file));
    const synced = readLock(file);
    synced.files['i18n/resolved-sets.json'] = 'written by a sync meanwhile';
    writeLock(file, synced);
    const written = writeLanguage(root, run, { tag: 'fr', catalog: {} });
    expect(written).toContain(LOCK_FILE);
    expect(readLock(file).files['i18n/resolved-sets.json']).toBe('written by a sync meanwhile');
    expect(readLock(file).files['i18n/fr.json']).toBeDefined();
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it('refuse a second run on the product at once, and leave its hold to it', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const before = readFileSync(path.join(root, LOCK_FILE), 'utf8');
    const hold = takeHold(path.join(root, RUN_FILE));
    const client = fakeClient({ keep: KEEP });
    await expect(translate(root, { client, cells: CELLS })).rejects.toThrow(`${holdFileOf(path.join(root, RUN_FILE))}: held by pid ${process.pid}`);
    expect(client.requests).toEqual([]);
    expect(readFileSync(path.join(root, LOCK_FILE), 'utf8')).toBe(before);
    hold.release();
    await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests.length).toBeGreaterThan(0);
    expect(existsSync(holdFileOf(path.join(root, RUN_FILE)))).toBe(false);
  });
});
