#!/usr/bin/env tsx
/**
 * The fetch before `quality:local`'s acceptance parity check: `acceptance:inventory:check:local` runs this, then
 * `acceptance:inventory:check --base origin/main`, so a branch that changes the suite without rewriting the records
 * fails here and not first in CI's `Acceptance parity` job.
 *
 *   tsx scripts/acceptance-inventory-local.ts
 *
 * CI compares against the commit the run's tree was built on (`refs/parity/base`). Locally that is `origin/main` as
 * the last fetch left it, so this fetches it and says what the check will compare against:
 *
 * - the fetch fails and `origin/main` exists: git's error, then a warning naming the local ref's commit and date;
 *   whether `HEAD` is behind the remote main is then not known. Exit 0, and the check runs;
 * - the fetch fails and there is no `origin/main`: exit 2, and nothing is checked;
 * - `HEAD` does not contain `origin/main`: a warning, exit 0. CI checks the branch merged into `main`, so a branch
 *   behind it is not checked as CI will check it until it is rebased onto `origin/main`.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_REF = 'origin/main';

/** What the fetch found: the lines to print and whether the check can run. */
export interface BaseVerdict {
  readonly run: boolean;
  readonly warnings: readonly string[];
}

/** Git's stdout, or `undefined` when it fails. Its stderr goes to ours, so its own error is what the reader sees. */
function git(cwd: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  } catch {
    return undefined;
  }
}

/** Fetch `origin/main` in `cwd`'s repository and decide whether the `--base origin/main` check can run. */
export function prepareBase(cwd: string): BaseVerdict {
  const warnings: string[] = [];
  const fetched = git(cwd, ['fetch', '--no-tags', '--quiet', 'origin', `+refs/heads/main:refs/remotes/${BASE_REF}`]);
  if (fetched === undefined) {
    // `--quiet` keeps a missing ref silent, so the fetch's error is the only one above the warning.
    const exists = git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${BASE_REF}`]) !== undefined;
    const tip = exists ? git(cwd, ['log', '-1', '--format=%h %cI', `refs/remotes/${BASE_REF}`, '--']) : undefined;
    if (tip === undefined) {
      warnings.push(`could not fetch ${BASE_REF} (git's error above) and there is no local ${BASE_REF}: nothing was checked`);
      return { run: false, warnings };
    }
    warnings.push(
      `could not fetch ${BASE_REF} (git's error above): checking against the local ${BASE_REF}, ${tip}; ` +
        'whether HEAD is behind the remote main is not known',
    );
  }
  if (git(cwd, ['merge-base', '--is-ancestor', `refs/remotes/${BASE_REF}`, 'HEAD']) === undefined) {
    warnings.push(
      `HEAD does not contain ${BASE_REF}: CI checks this branch merged into main, so rebase onto ${BASE_REF} ` +
        'to check what CI will check.',
    );
  }
  return { run: true, warnings };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const verdict = prepareBase(PACKAGE_ROOT);
  for (const warning of verdict.warnings) console.error(`acceptance-inventory-local: ${warning}`);
  process.exitCode = verdict.run ? 0 : 2;
}
