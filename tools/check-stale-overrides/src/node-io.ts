/**
 * The real {@link Io}: the filesystem, `pnpm install --lockfile-only` and the
 * npm registry. Kept out of `index.ts`, which runs the check on import, so the
 * pnpm probe can be exercised against a real workspace by an integration test.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolutionPerformed } from './pnpm-output.js';
import type { Io } from './types.js';

export const nodeIo: Io = {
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
      // Every call here is a re-resolution the verdicts read, so pnpm's
      // optimistic repeat install is off for all of them. That fast path
      // compares node_modules/.pnpm-workspace-state-v1.json with the manifests
      // and a fixed set of settings — not `peerDependencyRules`, not whether a
      // lockfile exists — and answers `Already up to date` without resolving.
      // After any full install (a fresh scaffold) pnpm 11.1.2 took it for every
      // allowance probe and wrote no lockfile (gco-devkit#1099). pnpm 11.28.11,
      // flag or no flag, writes the installed lockfile back after a full install
      // without resolving or checking peers; the allowance probe's fresh
      // modules path below is what makes it resolve.
      const args = [
        'install',
        '--lockfile-only',
        '--no-optimistic-repeat-install',
        '--reporter',
        'append-only',
      ];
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
      // `encoding: 'utf-8'` above makes both streams strings on the thrown error.
      const captured = streams
        .map((s) => (error !== null && typeof error === 'object' ? (error as Record<string, unknown>)[s] : undefined))
        .map((text) => (typeof text === 'string' ? text : ''))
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
