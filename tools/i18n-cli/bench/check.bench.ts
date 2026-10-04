/**
 * PD-13's time budget: `gco-i18n check` on 216 languages × 1,000 keys, timed as the pre-commit hook runs it (the
 * built CLI in a fresh Node process, wall clock). Also times `sync` (first run and the no-op second run) and reports
 * the lockfile's size. Prints one JSON record with the machine; exits 1 when `check` is over the budget.
 *
 *   pnpm -C tools/i18n-cli build && pnpm -C tools/i18n-cli bench
 *
 * Budget: GCO_I18N_BENCH_BUDGET_MS, default 3000 (PD-13, the development machine). The CI step sets its own.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LANGUAGES } from '@galanov-and-co/i18n/registry';

import { LOCK_FILE, readLock, writeLock } from '../src/index.js';
import { DATA_PACKAGES } from '../src/preflight/versions.js';
import { fill } from '../test/fill.ts';

const KEYS = 1000;
const RUNS = 5;
const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const budget = Number(process.env['GCO_I18N_BENCH_BUDGET_MS'] ?? 3000);

/** 1,000 source messages in the shapes a product has: plain, placeholder, plural, rich text, length-limited. */
function english(): Record<string, Record<string, unknown>> {
  const en: Record<string, Record<string, unknown>> = {};
  for (let i = 0; i < KEYS; i += 1) {
    const n = String(i).padStart(4, '0');
    const entry: Record<string, unknown> = { context: `Bench message ${n}: a label on screen ${i % 40}.` };
    if (i % 10 === 0) entry['message'] = `{count, plural, one {# saved story in list ${n}} other {# saved stories in list ${n}}}`;
    else if (i % 7 === 0) entry['message'] = `Welcome back, {name}. Your library ${n} has new stories tonight.`;
    else if (i % 13 === 0) entry['message'] = `Read the <link>terms of section ${n}</link> before you continue.`;
    else entry['message'] = `Bedtime story number ${n} about the quiet forest and the moon.`;
    if (i % 5 === 0 && i % 10 !== 0) entry['maxLength'] = 120;
    en[`screen${String(i % 40).padStart(2, '0')}.item${n}`] = entry;
  }
  return en;
}

function time(args: readonly string[]): { ms: number; status: number | null; stderr: string } {
  const start = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { ms: Math.round(ms), status: result.status, stderr: result.stderr.slice(0, 2000) };
}

const root = mkdtempSync(path.join(os.tmpdir(), 'gco-i18n-bench-'));
try {
  const maxTier = Math.max(...LANGUAGES.map((l) => l.tier));
  const spec = {
    name: 'bench',
    // At 216 × 1,000 the lock is about 54 MB, over the per-file limit (PD-100) until gco-devkit#669 splits it.
    i18n: {
      defaultLocale: 'en',
      maxTier,
      budget: { fileBytes: 62_914_560, reason: 'one lock for 216 languages x 1,000 keys until gco-devkit#669 splits it per language' },
    },
    components: [{ name: 'web', type: 'frontend', path: 'frontend' }],
  };
  mkdirSync(path.join(root, 'i18n'), { recursive: true });
  mkdirSync(path.join(root, 'frontend'), { recursive: true });
  writeFileSync(path.join(root, '.gco.spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  writeFileSync(path.join(root, 'i18n', 'brief.md'), 'Bedtime stories for children; calm, warm, simple words.\n');
  writeFileSync(path.join(root, 'i18n', 'en.json'), `${JSON.stringify(english(), null, 2)}\n`);
  // The page loads the format data sync writes, so it installs FormatJS (PD-110); a manifest is all preflight reads.
  for (const { pkg, version } of DATA_PACKAGES) {
    mkdirSync(path.join(root, 'node_modules', pkg), { recursive: true });
    writeFileSync(path.join(root, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
  }

  const syncFirst = time(['sync', '--root', root]);
  if (syncFirst.status !== 0) throw new Error(`sync failed: ${syncFirst.stderr}`);
  fill(root);
  const syncAfterFill = time(['sync', '--root', root]);
  const syncNoop = time(['sync', '--root', root]);
  const checks = Array.from({ length: RUNS }, () => time(['check', '--root', root]));
  const failed = checks.find((c) => c.status !== 0);
  if (failed !== undefined) throw new Error(`check did not pass: ${failed.stderr}`);
  // Control: the timed runs validated every catalog to the last key. A stale entry for the last language's last
  // key must make check fail, naming it.
  const lockFile = path.join(root, LOCK_FILE);
  const lockBytes = statSync(lockFile).size;
  const lock = readLock(lockFile);
  const last = Object.keys(lock.entries).sort().at(-1) as string;
  const lastKey = Object.keys(lock.entries[last] ?? {}).sort().at(-1) as string;
  const pristine = lock.entries[last]?.[lastKey];
  (lock.entries[last] as Record<string, unknown>)[lastKey] = { ...pristine, source: 'stale' };
  writeLock(lockFile, lock);
  const control = time(['check', '--root', root]);
  if (control.status !== 1 || !control.stderr.includes(`i18n/${last}.json  ${lastKey}`)) {
    throw new Error(`control: check did not report the stale ${last} ${lastKey}: ${control.stderr}`);
  }
  const sorted = checks.map((c) => c.ms).sort((a, b) => a - b);
  const record = {
    languages: LANGUAGES.length,
    /** Every language's catalog, en and the two pseudo-locales included, as sync wrote them. */
    catalogs: readdirSync(path.join(root, 'i18n')).filter((f) => f.endsWith('.json') && f !== 'resolved-sets.json').length,
    keys: KEYS,
    check: { runs: sorted, median: sorted[Math.floor(RUNS / 2)], max: sorted[RUNS - 1], budget },
    sync: { first: syncFirst.ms, afterFill: syncAfterFill.ms, noop: syncNoop.ms },
    lockBytes,
    machine: {
      platform: `${os.platform()} ${os.release()} ${os.arch()}`,
      cpu: os.cpus()[0]?.model,
      cores: os.cpus().length,
      memoryGiB: Math.round(os.totalmem() / 2 ** 30),
      node: process.version,
    },
  };
  process.stdout.write(`${JSON.stringify(record)}\n`);
  if ((record.check.max ?? Infinity) > budget) {
    process.stderr.write(`check-bench: ${record.check.max} ms is over the ${budget} ms budget (PD-13)\n`);
    process.exitCode = 1;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
