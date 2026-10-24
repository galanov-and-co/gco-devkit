#!/usr/bin/env node
/**
 * `check-stale-overrides` — the retirement checker for every suppression the
 * portfolio's dependency policy admits.
 *
 * `portfolio/rules/devops/security-scanning.md` §6 and
 * `portfolio/rules/devops/licenses.md` §6 require one for every suppression
 * mechanism. Before gco-devkit#191 this tool read the root `package.json` alone,
 * which pnpm 11 ignores: run in a real repo it printed
 * `No overrides found in package.json.` and exited 0 with a live emergency
 * override sitting in `pnpm-workspace.yaml`.
 *
 * Usage:
 *   check-stale-overrides                 report, exit 1 when something is stale
 *   check-stale-overrides --apply         remove the stale entries and re-resolve
 *   check-stale-overrides --skip-registry skip the Renovate half (offline), visibly
 *
 * Interrupt safety: the probe window rewrites pnpm-workspace.yaml in place, so
 * SIGINT/SIGTERM are handled and the tree is restored before exiting. See
 * src/rollback.ts.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCheck } from './check.js';
import { resolutionPerformed } from './pnpm-output.js';
import { printReport } from './report.js';
import { installSignalHandlers } from './rollback.js';
import type { Io } from './types.js';

const nodeIo: Io = {
  exists: (filePath) => existsSync(filePath),
  readFile: (filePath) => readFileSync(filePath, 'utf-8'),
  writeFile: (filePath, content) => {
    writeFileSync(filePath, content);
  },
  copyFile: (from, to) => {
    copyFileSync(from, to);
  },
  removeFile: (filePath) => {
    rmSync(filePath, { force: true });
  },
  resolve: (cwd, peerProbe = false) => {
    let probeDir: string | undefined;
    try {
      const args = ['install', '--lockfile-only', '--reporter', 'append-only'];
      if (peerProbe) {
        // A fresh, uncreated modules path avoids pnpm's populated-node_modules
        // shortcut on minors that can write a lockfile without checking peers.
        probeDir = mkdtempSync(join(tmpdir(), 'gco-peer-probe-'));
        args.push('--modules-dir', join(probeDir, 'node_modules'));
      }
      const output = execFileSync('pnpm', args, {
        cwd,
        stdio: 'pipe',
        encoding: 'utf-8',
        timeout: 300_000,
      });
      return {
        ok: true,
        resolutionPerformed: resolutionPerformed(output),
      };
    } catch (error) {
      // pnpm prints ERR_PNPM_PEER_DEP_ISSUES on STDOUT, so stderr alone loses the
      // very line that says why the allowance is load-bearing.
      const streams = ['stdout', 'stderr'] as const;
      const captured = streams
        .map((s) =>
          error !== null && typeof error === 'object' && s in error
            ? String((error as Record<string, unknown>)[s] ?? '')
            : '',
        )
        .filter((text) => text.trim().length > 0);
      return { ok: false, stderr: captured.length > 0 ? captured.join('\n') : String(error) };
    } finally {
      if (probeDir !== undefined) rmSync(probeDir, { recursive: true, force: true });
    }
  },
  publishedVersions: (packageName) => {
    const raw = execFileSync('npm', ['view', packageName, 'versions', '--json'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'string') return [parsed];
    if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === 'string');
    throw new Error('`npm view … versions --json` returned neither a string nor an array');
  },
  log: (line) => {
    console.log(line);
  },
};

// Before the first probe, never after: the probe window is exactly where an
// uncaught SIGINT leaves pnpm-workspace.yaml as the stripped copy, justification
// comments and all. See src/rollback.ts for what the handler can and cannot save.
installSignalHandlers(
  {
    on: (signal, handler) => {
      process.on(signal, handler);
    },
    exit: (code) => {
      process.exit(code);
    },
  },
  (line) => {
    process.stderr.write(`${line}\n`);
  },
);

// process.cwd(), so the tool operates on the project that invokes it rather than
// its own installation directory inside node_modules.
const outcome = runCheck(
  process.cwd(),
  {
    apply: process.argv.includes('--apply'),
    skipRegistry: process.argv.includes('--skip-registry'),
  },
  nodeIo,
);

printReport(outcome.report, nodeIo);

if (outcome.exitCode === 0 && process.argv.includes('--apply')) {
  const removed = [...outcome.report.removable.overrides, ...outcome.report.removable.allowedVersions];
  if (removed.length > 0) {
    console.log('');
    console.log(`--apply: removed ${removed.join(', ')} from pnpm-workspace.yaml and re-resolved.`);
  }
}

process.exit(outcome.exitCode);
