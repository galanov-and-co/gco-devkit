/**
 * Where the lock's hold lives (src/lock/hold.ts): for a product's lock, beside `i18n/`, never in it; for any other,
 * beside the lock. A scaffold's dev stack rebuilds every image on any change in `i18n/` (Compose's `rebuild` watch
 * rule), so a run that changes nothing there must touch nothing there, the hold included (decisions.md PD-119). And the
 * upgrade from 2.4.1, which held inside `i18n/`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { check } from '../src/check/index.js';
import { HoldTimeout, holdFileOf, holding, stealFileOf, takeHold } from '../src/lock/hold.js';
import { importLock } from '../src/lock/import.js';
import { LOCK_FILE, readProduct } from '../src/product.js';
import { fakeClient } from '../src/translate/client.js';
import { RUN_FILE, translate } from '../src/translate/run.js';
import { copyFixture, runSync } from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const HOLD = path.join(import.meta.dirname, '..', 'dist', 'lock', 'hold.js');
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

/** A pid that existed and has exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  return Number(child.stdout);
}

function gcoI18n(root: string, args: readonly string[]): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args, '--root', root], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

/** A modification time no write made during a test leaves behind. */
const AGED = new Date('2000-01-01T00:00:00Z');

/** `dir` and everything under it: each one's modification time and status-change time. */
function snapshot(dir: string): string[] {
  return ['.', ...readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()].map((name) => {
    const { mtimeNs, ctimeNs } = statSync(path.join(dir, name), { bigint: true });
    return `${name} ${mtimeNs} ${ctimeNs}`;
  });
}

/**
 * Runs `run` and returns `dir` before and after it. Every modification time under `dir` is set to AGED first, so a write
 * to a file, or an entry made, renamed or removed, leaves the present time on the file or on its directory: never AGED,
 * whatever the resolution of the file system's clock. A change of attributes alone moves the status-change time.
 */
async function beforeAndAfter(dir: string, run: () => unknown): Promise<{ before: string[]; after: string[] }> {
  for (const name of [...readdirSync(dir, { recursive: true, encoding: 'utf8' }), '.']) utimesSync(path.join(dir, name), AGED, AGED);
  const before = snapshot(dir);
  await run();
  // A write the command left pending lands before the second look.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { before, after: snapshot(dir) };
}

/** A product synced and translated, so every command after it has nothing to change. */
async function settled(): Promise<string> {
  const root = copyFixture('web-only');
  runSync(root);
  await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
  runSync(root);
  return root;
}

describe('the hold location', () => {
  it("is the i18n/ folder's parent for a lock in an i18n/ folder: the product root for i18n/translate.lock", () => {
    // The lock's directory is resolved through symlinks (the system temp dir is one on macOS).
    const root = realpathSync(copyFixture('web-only'));
    expect(holdFileOf(path.join(root, LOCK_FILE))).toBe(path.join(root, '.i18n.translate.lock.held'));
    expect(holdFileOf(path.join(root, RUN_FILE))).toBe(path.join(root, '.i18n.translate.run.held'));
    expect(stealFileOf(holdFileOf(path.join(root, LOCK_FILE)))).toBe(path.join(root, '.i18n.translate.lock.steal.held'));
  });

  it('is beside the lock, as in 2.4.1, for a lock in any other folder', () => {
    const root = realpathSync(copyFixture('web-only'));
    expect(holdFileOf(path.join(root, 'locks', 'translate.lock'))).toBe(path.join(root, 'locks', '.translate.lock.held'));
    expect(holdFileOf(path.join(root, 'translate.lock'))).toBe(path.join(root, '.translate.lock.held'));
  });

  it('is one hold for one lock reached through a symlinked i18n/ and through its target', () => {
    const root = realpathSync(copyFixture('web-only'));
    const target = path.join(root, 'store', 'product-a', 'i18n');
    mkdirSync(path.dirname(target), { recursive: true });
    renameSync(path.join(root, 'i18n'), target);
    symlinkSync(target, path.join(root, 'i18n'));
    const viaLink = path.join(root, LOCK_FILE);
    const viaTarget = path.join(target, 'translate.lock');
    expect(holdFileOf(viaLink)).toBe(holdFileOf(viaTarget));
    const hold = takeHold(viaLink);
    try {
      expect(() => takeHold(viaTarget, { timeoutMs: 0 })).toThrow(HoldTimeout);
    } finally {
      hold.release();
    }
  });

  it('is beside the lock, inside the target, for an i18n/ that is a symlink to a folder with another name', () => {
    // The folder's name is read after the symlink is resolved, so such a product keeps the 2.4.1 location.
    const root = realpathSync(copyFixture('web-only'));
    const target = path.join(root, 'store', 'catalogs');
    mkdirSync(path.dirname(target), { recursive: true });
    renameSync(path.join(root, 'i18n'), target);
    symlinkSync(target, path.join(root, 'i18n'));
    expect(holdFileOf(path.join(root, LOCK_FILE))).toBe(path.join(target, '.translate.lock.held'));
    expect(holdFileOf(path.join(target, 'translate.lock'))).toBe(path.join(target, '.translate.lock.held'));
  });

  it('lets lock import --into name a lock whose folder is writable and whose folder\'s parent is not', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const parent = path.join(root, 'read-only');
    const into = path.join(parent, 'locks', 'translate.lock');
    mkdirSync(path.dirname(into), { recursive: true });
    copyFileSync(path.join(root, LOCK_FILE), into);
    chmodSync(parent, 0o555);
    try {
      expect(await gcoI18n(root, ['lock', 'import', '--from', path.join(root, LOCK_FILE), '--into', into])).toEqual({ status: 0, stderr: '' });
    } finally {
      chmodSync(parent, 0o755);
    }
    expect(readdirSync(path.dirname(into))).toEqual(['translate.lock']);
  });

  it('follows the lock path, not the working directory', () => {
    const root = copyFixture('web-only');
    const lockFile = path.join(root, LOCK_FILE);
    // The holder runs from another directory and names the lock by a path relative to it.
    const cwd = path.join(root, 'frontend');
    const relative = JSON.stringify(path.relative(cwd, lockFile));
    const script = `const m = await import(${JSON.stringify(pathToFileURL(HOLD).href)}); m.takeHold(${relative});`;
    // The child exits holding it, so the file stays where the lock path put it.
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, encoding: 'utf8' });
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    expect(readdirSync(root)).toContain('.i18n.translate.lock.held');
    expect(readdirSync(cwd).filter((name) => name.endsWith('.held'))).toEqual([]);
    expect(readdirSync(path.join(root, 'i18n')).filter((name) => name.endsWith('.held'))).toEqual([]);
  });

  it('is matched by the unanchored .*.held and .*.tmp ignore lines, in every file it writes', () => {
    const held = path.basename(holdFileOf(path.join('/p', LOCK_FILE)));
    for (const name of [held, path.basename(stealFileOf(held)), `${held}.123.${UUID}.tmp`]) expect(name).toMatch(/^\..*\.(held|tmp)$/);
  });
});

describe('a run with nothing to change', () => {
  it('leaves i18n/ untouched: sync', async () => {
    const root = await settled();
    const seen = await beforeAndAfter(path.join(root, 'i18n'), () => expect(runSync(root)).toEqual({ written: [], removed: [], dropped: [], fromTool: ['web'] }));
    expect(seen.after).toEqual(seen.before);
  });

  it('leaves i18n/ untouched: sync --component', async () => {
    const root = await settled();
    const seen = await beforeAndAfter(path.join(root, 'i18n'), async () => expect(await gcoI18n(root, ['sync', '--component', 'web'])).toEqual({ status: 0, stderr: '' }));
    expect(seen.after).toEqual(seen.before);
  });

  it('leaves i18n/ untouched: check', async () => {
    const root = await settled();
    const seen = await beforeAndAfter(path.join(root, 'i18n'), () => expect(check(readProduct(root))).toEqual([]));
    expect(seen.after).toEqual(seen.before);
  });

  it('leaves i18n/ untouched: lock import', async () => {
    const root = await settled();
    const lockFile = path.join(root, LOCK_FILE);
    const seen = await beforeAndAfter(path.join(root, 'i18n'), () => expect(importLock(lockFile, lockFile)).toEqual({ changed: [], skipped: [], written: false }));
    expect(seen.after).toEqual(seen.before);
  });

  it('leaves i18n/ untouched: translate', async () => {
    const root = await settled();
    const client = fakeClient({ keep: KEEP });
    const seen = await beforeAndAfter(path.join(root, 'i18n'), async () => expect((await translate(root, { client, cells: CELLS })).written).toEqual([]));
    expect(client.requests).toEqual([]);
    expect(seen.after).toEqual(seen.before);
  });

  it('leaves nothing at the product root once done', async () => {
    const root = await settled();
    const before = readdirSync(root).sort();
    runSync(root);
    expect(await gcoI18n(root, ['sync', '--component', 'web'])).toEqual({ status: 0, stderr: '' });
    expect(readdirSync(root).sort()).toEqual(before);
  });
});

describe('a dead holder at the new location', () => {
  it('is recovered by the next sync', () => {
    const root = copyFixture('web-only');
    const held = path.join(root, '.i18n.translate.lock.held');
    writeFileSync(held, `${JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead' })}\n`);
    writeFileSync(`${held}.${deadPid()}.${UUID}.tmp`, JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead waiter' }));
    expect(runSync(root).written).toContain(LOCK_FILE);
    expect(readdirSync(root).filter((name) => name.startsWith('.i18n.'))).toEqual([]);
  });
});

describe('a hold 2.4.1 left in i18n/', () => {
  /** The files 2.4.1 kept beside the lock: its hold, a waiter's staged holder and a steal hold. */
  const legacy = (root: string) => {
    const held = path.join(root, 'i18n', '.translate.lock.held');
    return { held, staged: `${held}.${deadPid()}.${UUID}.tmp`, steal: path.join(root, 'i18n', '.translate.lock.steal.held') };
  };

  it('is removed, with its staged holder, when its holder is dead', () => {
    const root = copyFixture('web-only');
    const files = legacy(root);
    writeFileSync(files.held, `${JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead 2.4.1' })}\n`);
    writeFileSync(files.staged, JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead 2.4.1 waiter' }));
    expect(holding(path.join(root, LOCK_FILE), () => 'ran', { timeoutMs: 0 })).toBe('ran');
    expect(readdirSync(path.join(root, 'i18n')).filter((name) => name.startsWith('.translate.lock.'))).toEqual([]);
  });

  it('is neither waited on nor removed while its holder lives, nor when its holder cannot be probed', () => {
    const root = copyFixture('web-only');
    const files = legacy(root);
    // pid 1 is alive and not ours to signal; another host's pid cannot be probed.
    for (const holder of [
      { pid: process.pid, host: hostname(), token: 'live 2.4.1' },
      { pid: 1, host: hostname(), token: 'another user' },
      { pid: deadPid(), host: `not-${hostname()}`, token: 'remote' },
    ]) {
      const text = `${JSON.stringify(holder)}\n`;
      writeFileSync(files.held, text);
      expect(holding(path.join(root, LOCK_FILE), () => 'ran', { timeoutMs: 0 })).toBe('ran');
      expect(() => runSync(root)).not.toThrow();
      expect(readFileSync(files.held, 'utf8')).toBe(text);
    }
    writeFileSync(files.held, 'not json');
    expect(holding(path.join(root, LOCK_FILE), () => 'ran', { timeoutMs: 0 })).toBe('ran');
    expect(readFileSync(files.held, 'utf8')).toBe('not json');
  });

  it("is left to a live 2.4.1 stealer that is removing it, and its steal hold kept", () => {
    const root = copyFixture('web-only');
    const files = legacy(root);
    writeFileSync(files.held, `${JSON.stringify({ pid: deadPid(), host: hostname(), token: 'dead 2.4.1' })}\n`);
    const stealer = `${JSON.stringify({ pid: process.pid, host: hostname(), token: 'live 2.4.1 stealer' })}\n`;
    writeFileSync(files.steal, stealer);
    expect(holding(path.join(root, LOCK_FILE), () => 'ran', { timeoutMs: 0 })).toBe('ran');
    expect(existsSync(files.held)).toBe(true);
    expect(readFileSync(files.steal, 'utf8')).toBe(stealer);
  });
});
