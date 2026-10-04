/**
 * Scoped syncs run concurrently: lefthook's parallel hooks run each component's `i18n:sync --component <name>`, and
 * `pnpm -r --workspace-concurrency=2` runs two at once. Each re-reads the lock while it holds it and applies its own
 * changes there, so none of them loses another's (gco-devkit#715 review, decisions.md PD-114).
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LOCK_FILE, SETS_FILE } from '../src/product.js';
import { copyFixture, readJson, runSync, writeJson } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const COMPONENTS = ['web', 'app', 'api'];
const ITERATIONS = 12;

function gcoI18n(root: string, args: readonly string[]): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args, '--root', root], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function copyOf(root: string): string {
  const copy = mkdtempSync(path.join(tmpdir(), 'gco-i18n-concurrent-'));
  copies.push(copy);
  cpSync(root, copy, { recursive: true });
  return copy;
}

/** A key added since the last sync: every component's `messages.d.ts`, and so its recorded hash, changes. */
function addKey(root: string): void {
  const en = readJson(root, 'i18n/en.json');
  writeJson(root, 'i18n/en.json', { ...en, 'home.added': { message: 'Added', context: 'A key added after the last sync.' } });
}

describe('concurrent scoped syncs', () => {
  it(`keep every component's lock update (${ITERATIONS} iterations of ${COMPONENTS.length} processes)`, async () => {
    const synced = copyFixture('web-mobile-worker');
    runSync(synced);
    addKey(synced);
    // The tree synced unscoped is what the concurrent runs must leave.
    const reference = copyOf(synced);
    runSync(reference);
    const expected = readFileSync(path.join(reference, LOCK_FILE), 'utf8');
    const failures: number[] = [];
    for (let n = 0; n < ITERATIONS; n += 1) {
      const root = copyOf(synced);
      const results = await Promise.all(COMPONENTS.map((name) => gcoI18n(root, ['sync', '--component', name])));
      expect(results.map((r) => r.status), results.map((r) => r.stderr).join('\n')).toEqual(COMPONENTS.map(() => 0));
      expect(readFileSync(path.join(root, SETS_FILE), 'utf8')).toBe(readFileSync(path.join(reference, SETS_FILE), 'utf8'));
      if (readFileSync(path.join(root, LOCK_FILE), 'utf8') !== expected) failures.push(n);
      // The fixture has no translations, so only the preflight's class is judged: it refuses a lock that lost an update.
      else if (n === ITERATIONS - 1) expect(await gcoI18n(root, ['check', '--class', 'preflight'])).toEqual({ status: 0, stderr: '' });
    }
    expect(failures, `iterations whose lock lost an update: ${failures.join(', ')}`).toEqual([]);
  }, 240_000);
});
