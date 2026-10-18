/**
 * The lock's hold (src/lock/hold.ts) and the writes made under it (src/lock/shared.ts, src/atomic.ts): one writer at a
 * time, a dead holder's file recovered, a live or unprobeable one refused after the wait, and every write by rename.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { replaceFile, writerOf } from '../src/atomic.js';
import { emptyLock, readLock, serializeLock, writeLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import { holdFileOf, holding, stageHolder, steal, stealFileOf, takeHold } from '../src/lock/hold.js';
import { reconcile, updateLock } from '../src/lock/shared.js';
import type { Tracked } from '../src/lock/shared.js';
import { LOCK_FILE, readProduct, SETS_FILE } from '../src/product.js';
import { builtDirectories } from '../src/sync/index.js';
import { fakeClient } from '../src/translate/client.js';
import { RUN_FILE, translate } from '../src/translate/run.js';
import { writeLanguage, writeLockFile } from '../src/translate/write.js';
import { copyFixture, readJson, runSync, writeJson } from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const WRITE = path.join(import.meta.dirname, '..', 'dist', 'translate', 'write.js');
const HOLD = path.join(import.meta.dirname, '..', 'dist', 'lock', 'hold.js');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-hold-'));
  dirs.push(dir);
  return dir;
}

/** A lock path in its own directory of a scratch root, so its hold lands in the scratch root. */
function lockPath(): string {
  const dir = path.join(scratch(), 'i18n');
  mkdirSync(dir);
  return path.join(dir, 'translate.lock');
}

/** A pid that existed and has exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  return Number(child.stdout);
}

const holderFile = (lockFile: string, holder: { pid: number; host: string; token: string }): void =>
  writeFileSync(holdFileOf(lockFile), `${JSON.stringify(holder)}\n`);

/** Files beside `file`'s hold the hold machinery left: staged holders and steal holds. */
const leftovers = (file: string): string[] =>
  readdirSync(path.dirname(holdFileOf(file))).filter((name) => name.endsWith('.tmp') || name.endsWith('.steal.held'));

const sample = (hash: string): Lock => ({ ...emptyLock(), files: { 'a/messages.d.ts': hash } });

describe('the hold', () => {
  it('is one process at a time, and is gone once released', () => {
    const file = lockPath();
    const hold = takeHold(file);
    expect(existsSync(holdFileOf(file))).toBe(true);
    expect(() => takeHold(file, { timeoutMs: 50 })).toThrow(`${holdFileOf(file)} is held by pid ${process.pid} on ${hostname()}.`);
    hold.release();
    expect(existsSync(holdFileOf(file))).toBe(false);
    expect(holding(file, () => 'ran')).toBe('ran');
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it('is given up when the work throws', () => {
    const file = lockPath();
    expect(() =>
      holding(file, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it("recovers a dead holder's file on this host", () => {
    const file = lockPath();
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    expect(holding(file, () => readFileSync(holdFileOf(file), 'utf8'))).toContain(`"pid":${process.pid}`);
    expect(existsSync(holdFileOf(file))).toBe(false);
    expect(existsSync(stealFileOf(holdFileOf(file)))).toBe(false);
    expect(leftovers(file)).toEqual([]);
  });

  it("recovers a dead holder's file when a dead stealer's file is also left", () => {
    const file = lockPath();
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    writeFileSync(stealFileOf(holdFileOf(file)), JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead stealer' }));
    expect(holding(file, () => 'ran', { timeoutMs: 1000 })).toBe('ran');
    expect(existsSync(holdFileOf(file))).toBe(false);
  });

  it("recovers a dead holder's file past a dead stealer's guard with no wait at all, as translate's run hold does", () => {
    const file = lockPath();
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    writeFileSync(stealFileOf(holdFileOf(file)), JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead stealer' }));
    expect(holding(file, () => 'ran', { timeoutMs: 0 })).toBe('ran');
    expect(existsSync(holdFileOf(file))).toBe(false);
    expect(leftovers(file)).toEqual([]);
  });

  it("refuses after the wait, naming a steal guard that names no holder it can read, when it blocks a dead holder's removal", () => {
    const file = lockPath();
    const held = holdFileOf(file);
    const guard = stealFileOf(held);
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    writeFileSync(guard, 'not json');
    expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(
      `${guard}, a steal guard that names no holder it can read, blocks the removal of ${held}, whose holder is gone. ` +
        `If no gco-i18n command runs, remove ${guard} and run again.`,
    );
    expect(readFileSync(guard, 'utf8')).toBe('not json');
  });

  it("refuses after the wait, naming the file, when the holder is another host's, another user's or unreadable", () => {
    const file = lockPath();
    // pid 1 is alive and not ours to signal: kill(1, 0) fails with EPERM, which is a live holder, never a dead one.
    for (const holder of [
      { pid: deadPid(), host: `not-${hostname()}`, token: 'remote' },
      { pid: 1, host: hostname(), token: 'another user' },
    ]) {
      holderFile(file, holder);
      expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(`${holdFileOf(file)} is held by pid ${holder.pid} on ${holder.host}.`);
      expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(`If no gco-i18n command runs, remove ${holdFileOf(file)} and run again.`);
      expect(JSON.parse(readFileSync(holdFileOf(file), 'utf8'))).toEqual(holder);
    }
    writeFileSync(holdFileOf(file), 'not json');
    expect(() => holding(file, () => 'ran', { timeoutMs: 50 })).toThrow(`${holdFileOf(file)} is present but names no holder it can read.`);
    expect(readFileSync(holdFileOf(file), 'utf8')).toBe('not json');
    expect(leftovers(file)).toEqual([]);
  });

  it("is not removed by a waiter that read a dead holder's token after a live successor took it", () => {
    const file = lockPath();
    const held = holdFileOf(file);
    // The waiter read the dead holder's token A; since then the steal ran elsewhere and a live process took the hold.
    const successor = { pid: process.pid, host: hostname(), token: 'B' };
    holderFile(file, successor);
    const staged = stageHolder(held, { pid: process.pid, host: hostname(), token: 'waiter' });
    expect(steal(held, { token: 'A' }, staged)).toBe(false);
    expect(JSON.parse(readFileSync(held, 'utf8'))).toEqual(successor);
    expect(existsSync(stealFileOf(held))).toBe(false);
  });

  it("is not removed by a waiter while a live waiter's steal is in progress", () => {
    const file = lockPath();
    const held = holdFileOf(file);
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    const stealer = `${JSON.stringify({ pid: process.pid, host: hostname(), token: 'live stealer' })}\n`;
    writeFileSync(stealFileOf(held), stealer);
    const staged = stageHolder(held, { pid: process.pid, host: hostname(), token: 'waiter' });
    expect(steal(held, { token: 'dead' }, staged)).toBe(false);
    expect(JSON.parse(readFileSync(held, 'utf8'))).toMatchObject({ token: 'dead' });
    expect(readFileSync(stealFileOf(held), 'utf8')).toBe(stealer);
  });

  it("waits, polling, while a live waiter's steal is in progress, and refuses at the deadline", () => {
    const file = lockPath();
    holderFile(file, { pid: deadPid(), host: hostname(), token: 'dead' });
    // The steal guard names this test's process, which lives for the whole wait.
    writeFileSync(stealFileOf(holdFileOf(file)), JSON.stringify({ pid: process.pid, host: hostname(), token: 'live stealer' }));
    // A child, so a loop that never sleeps or never reaches its deadline is killed rather than hanging the suite. It
    // counts the polls (each one sleeps through Atomics.wait).
    const script = [
      'let polls = 0;',
      'const wait = Atomics.wait;',
      'Atomics.wait = (...args) => { polls += 1; return wait(...args); };',
      `const m = await import(${JSON.stringify(pathToFileURL(HOLD).href)});`,
      'const started = Date.now();',
      `try { m.takeHold(${JSON.stringify(file)}, { timeoutMs: 300, pollMs: 10 }); process.stdout.write('taken'); }`,
      'catch (error) {',
      '  const result = { timeout: error instanceof m.HoldTimeout, message: error.message, polls, ms: Date.now() - started };',
      '  process.stdout.write(JSON.stringify(result));',
      '}',
    ].join('\n');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000 });
    expect(child.signal, 'the wait never ended').toBeNull();
    const result = JSON.parse(child.stdout) as { timeout: boolean; message: string; polls: number; ms: number };
    expect(result.timeout).toBe(true);
    // The refusal names what blocks the wait, the live stealer's guard, not the dead holder's file.
    const guard = stealFileOf(holdFileOf(file));
    expect(result.message).toBe(
      `${guard} is held by pid ${process.pid} on ${hostname()}, which is removing ${holdFileOf(file)}, whose holder is gone. ` +
        `If no gco-i18n command runs, remove ${guard} and run again.`,
    );
    expect(result.ms).toBeGreaterThanOrEqual(300);
    // 300 ms of 10 ms polls: about 30, and fewer on a loaded host, whose scheduler may oversleep each one. At least one
    // sleep with the wait at 300 ms or more means it slept rather than spun; at most 40 rules out thousands of
    // attempts with no real sleep between.
    expect(result.polls).toBeGreaterThanOrEqual(1);
    expect(result.polls).toBeLessThanOrEqual(40);
    expect(existsSync(holdFileOf(file))).toBe(true);
  });

  it('is released only by its own holder', () => {
    const file = lockPath();
    const hold = takeHold(file);
    const successor = { pid: process.pid, host: hostname(), token: 'successor' };
    holderFile(file, successor);
    hold.release();
    expect(JSON.parse(readFileSync(holdFileOf(file), 'utf8'))).toEqual(successor);
  });

  it("removes the staged holders killed waiters left, and keeps a live one's and other temporaries", () => {
    const file = lockPath();
    const held = holdFileOf(file);
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const dead = `${held}.${deadPid()}.${uuid}.tmp`;
    const live = `${held}.${process.pid}.${uuid}.tmp`;
    const other = path.join(path.dirname(held), `.i18n.translate.lock.${deadPid()}.${uuid}.tmp`);
    writeFileSync(dead, JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead' }));
    writeFileSync(live, JSON.stringify({ pid: process.pid, host: hostname(), token: 'live' }));
    writeFileSync(other, '{}');
    // A waiter killed between creating its record and writing it.
    const empty = `${held}.${deadPid()}.${uuid}.tmp`;
    writeFileSync(empty, '');
    holding(file, () => undefined);
    expect(existsSync(empty)).toBe(false);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it("keeps another host's staged holder, whose pid it cannot probe", () => {
    const file = lockPath();
    const pid = deadPid();
    const remote = `${holdFileOf(file)}.${pid}.0f8fad5b-d9cb-469f-a165-70867728950e.tmp`;
    writeFileSync(remote, JSON.stringify({ pid, host: `not-${hostname()}`, token: 'remote' }));
    holding(file, () => undefined);
    expect(existsSync(remote)).toBe(true);
  });

  it('is still taken by a waiter whose staged holder another process removed mid-wait', async () => {
    const file = lockPath();
    const held = holdFileOf(file);
    const hold = takeHold(file);
    const script = `import(${JSON.stringify(pathToFileURL(HOLD).href)}).then((m) => { m.takeHold(${JSON.stringify(file)}, { timeoutMs: 20000 }).release(); process.stdout.write('taken'); })`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    const stagedOf = () => readdirSync(path.dirname(held)).filter((name) => name.startsWith(`${path.basename(held)}.${child.pid}.`));
    for (let i = 0; i < 100 && stagedOf().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stagedOf()).toHaveLength(1);
    rmSync(path.join(path.dirname(held), stagedOf()[0] as string));
    hold.release();
    const code = await exited;
    expect(out).toBe('taken');
    expect(code).toBe(0);
    expect(leftovers(file)).toEqual([]);
  });

  it('leaves no staged holder behind however long it waits', () => {
    const file = lockPath();
    holderFile(file, { pid: deadPid(), host: `not-${hostname()}`, token: 'remote' });
    expect(() => takeHold(file, { timeoutMs: 200, pollMs: 1 })).toThrow('is held by pid');
    expect(leftovers(file)).toEqual([]);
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

describe('waiting on the hold', () => {
  it('keeps a translate recovery waiting while another process holds the lock', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const lockFile = path.join(root, LOCK_FILE);
    const temporary = path.join(root, 'i18n/.translate.lock.tmp');
    writeFileSync(temporary, readFileSync(lockFile, 'utf8'));
    const hold = takeHold(lockFile);
    const script = `import(${JSON.stringify(pathToFileURL(WRITE).href)}).then((m) => process.stdout.write(JSON.stringify(m.recover(${JSON.stringify(root)}))))`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(existsSync(temporary)).toBe(true);
    expect(child.exitCode).toBeNull();
    hold.release();
    expect(await exited).toBe(0);
    expect(JSON.parse(out)).toEqual(['i18n/.translate.lock.tmp']);
    expect(existsSync(temporary)).toBe(false);
  });

  it('refuses a sync at the timeout, saying its outputs were written, the lock was not, and what to run', () => {
    const root = copyFixture('web-only');
    runSync(root);
    const en = readJson(root, 'i18n/en.json');
    writeJson(root, 'i18n/en.json', { ...en, 'home.added': { message: 'Added', context: 'A key added after the last sync.' } });
    const lockFile = path.join(root, LOCK_FILE);
    const before = readFileSync(lockFile, 'utf8');
    holderFile(lockFile, { pid: deadPid(), host: `not-${hostname()}`, token: 'remote' });
    // Each reading of the clock is a minute on: the wait runs out at its first poll.
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 61_000));
    try {
      expect(() => runSync(root)).toThrow(
        /is held by pid \d+ on .*This sync wrote its outputs \([1-9]\d* changed\) but not i18n\/translate\.lock, so the lock does not record them yet: run gco-i18n sync again once the hold is free\.$/s,
      );
    } finally {
      clock.mockRestore();
    }
    expect(readFileSync(lockFile, 'utf8')).toBe(before);
  });
});

describe('writes by rename', () => {
  it('replaces the lock file rather than writing into it', () => {
    const file = lockPath();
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

  it('replaces only when the bytes differ', () => {
    const file = path.join(scratch(), 'fr.json');
    expect(replaceFile(file, '{"a":"b"}\n')).toBe(true);
    expect(replaceFile(file, '{"a":"b"}\n')).toBe(false);
    expect(replaceFile(file, '{}\n')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('{}\n');
    expect(readdirSync(path.dirname(file))).toEqual(['fr.json']);
  });

  it("names the writer's pid in its temporaries", () => {
    expect(writerOf('web/public/_i18n/.fr.json.123.0f8fad5b-d9cb-469f-a165-70867728950e.tmp')).toBe(123);
    expect(writerOf('web/public/_i18n/fr.json')).toBeUndefined();
    expect(writerOf('i18n/.fr.json.tmp')).toBeUndefined();
  });

  it("prunes a dead writer's temporary from a built directory, and leaves a live writer's", () => {
    const root = copyFixture('web-only');
    runSync(root);
    const dir = builtDirectories(readProduct(root))[0] as string;
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const live = `${dir}/.fr.json.${process.pid}.${uuid}.tmp`;
    const dead = `${dir}/.fr.json.${deadPid()}.${uuid}.tmp`;
    for (const file of [live, dead]) writeFileSync(path.join(root, file), '{}');
    const { removed } = runSync(root);
    expect(removed).toEqual([dead]);
    expect(existsSync(path.join(root, live))).toBe(true);
  });
});

describe('updateLock', () => {
  it('applies the change to the lock on disk, not to a copy read before', () => {
    const file = lockPath();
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
    await expect(translate(root, { client, cells: CELLS })).rejects.toThrow(`${holdFileOf(path.join(root, RUN_FILE))} is held by pid ${process.pid}`);
    expect(client.requests).toEqual([]);
    expect(readFileSync(path.join(root, LOCK_FILE), 'utf8')).toBe(before);
    hold.release();
    await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests.length).toBeGreaterThan(0);
    expect(existsSync(holdFileOf(path.join(root, RUN_FILE)))).toBe(false);
  });
});
