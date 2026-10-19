/**
 * No repository above `$TMPDIR` is discoverable from anywhere in the acceptance run (gco-devkit#1037).
 *
 * Every scaffold the suite makes lives under the suite root, `$TMPDIR/cga-acceptance-*`, and is made with
 * `git: false`, so it is not a repository. lefthook's npm postinstall runs `lefthook install` wherever an install
 * starts, and lefthook finds its repository through git's walk up from there. A local run whose `$TMPDIR` sits inside a
 * checkout therefore let any install overwrite that checkout's hooks: the explicit `pnpm install` rows, and every
 * `pnpm run` or `pnpm exec` in a copy without `node_modules`, which pnpm 11 precedes with an install
 * (`verifyDepsBeforeRun`).
 *
 * The guard is set once on the run's own environment, not per command, so no call site can miss it: the acceptance
 * config applies it when it loads, in the process that runs `global-setup.ts`, and `setup.ts` applies it again in
 * each worker. `GIT_CEILING_DIRECTORIES` holds `$TMPDIR`'s real path, so a repository the suite makes under it is still
 * found; `GIT_DIR` and the other variables git exports to hooks and `rebase --exec` are removed.
 */

import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noRepositoryAbove } from '../../src/scaffold/outside-any-repository.js';

/** Applies the guard to `env` in place: no repository above `root` is discoverable from below it. Idempotent. */
export function confineGitBelow(root: string, env: NodeJS.ProcessEnv = process.env): void {
  const ceiling = realpathSync.native(root);
  const existing = env['GIT_CEILING_DIRECTORIES'];
  const { set, unset } = noRepositoryAbove(ceiling, env);
  for (const name of unset) delete env[name];
  if (existing?.split(path.delimiter).includes(ceiling) === true) return;
  Object.assign(env, set);
}

/** The guard for the acceptance run: no repository above `$TMPDIR`. */
export function confineGitBelowTmpdir(env: NodeJS.ProcessEnv = process.env): void {
  confineGitBelow(tmpdir(), env);
}
