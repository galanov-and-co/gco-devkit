#!/usr/bin/env node
/**
 * Runs the unit suites a change can break, before a push: pull requests run no package suite (devkit-ci.yml).
 *
 *   pnpm test:affected [--list] [base]     base defaults to origin/main; --list prints the packages and stops
 *
 * pnpm selects every package changed since the merge base with `base`, uncommitted edits to tracked files included,
 * and every package that depends on one. It maps a lockfile or catalog change to no package, so one that comes
 * without a package.json change runs every suite.
 *
 * The selection is built first, since suites import other packages' `dist`. A red suite does not stop the rest:
 * without `--no-sort`, pnpm skips the dependents of a package whose suite failed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The pnpm arguments that select what `files`, changed since commit `base`, can break. */
export function selection(files, base) {
  const dependencies = files.some((file) => file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml');
  const manifest = files.some((file) => file.endsWith('/package.json'));
  return dependencies && !manifest ? ['-r'] : ['--filter', `...[${base}]`];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const git = (...argv) => execFileSync('git', argv, { encoding: 'utf8' }).trim();
  const base = git('merge-base', args.find((arg) => arg !== '--list') ?? 'origin/main', 'HEAD');
  const select = selection(git('diff', '--name-only', base).split('\n'), base);
  const pnpm = (...argv) => {
    const { status } = spawnSync('pnpm', [...select, ...argv], { stdio: 'inherit' });
    if (status !== 0) process.exit(status ?? 1);
  };
  pnpm('list', '--depth', '-1');
  if (!args.includes('--list')) {
    pnpm('--if-present', 'run', 'build');
    pnpm('--workspace-concurrency=1', '--no-bail', '--no-sort', '--if-present', 'run', 'test');
  }
}
