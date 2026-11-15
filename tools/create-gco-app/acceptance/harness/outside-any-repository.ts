/**
 * No repository above `$TMPDIR` or the suite base is discoverable from anywhere in the acceptance run
 * (gco-devkit#1037).
 *
 * Every scaffold the suite makes lives under a suite root, `<base>/cga-acceptance-*`, and is made with
 * `git: false`, so it is not a repository. lefthook's npm postinstall runs `lefthook install` wherever an install
 * starts, and lefthook finds its repository through git's walk up from there. A local run whose `$TMPDIR` sits inside a
 * checkout therefore let any install overwrite that checkout's hooks: the explicit `pnpm install` rows, and every
 * `pnpm run` or `pnpm exec` in a copy without `node_modules`, which pnpm 11 precedes with an install
 * (`verifyDepsBeforeRun`).
 *
 * The guard is set once on the run's own environment, not per command, so no call site can miss it: the acceptance
 * config applies it when it loads, in the process that runs `global-setup.ts`, before any worker exists. Every pool
 * starts its workers from that process, so they inherit it. `GIT_CEILING_DIRECTORIES` holds the real paths of
 * `$TMPDIR` and of the suite base (`suite-base.ts`; on macOS it is under the home directory, which may itself be a
 * repository), so a repository the suite makes under either is still found. `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` and
 * `GIT_INDEX_FILE` are removed, and a `core.hooksPath` passed as `git -c` or `GIT_CONFIG_COUNT` config is dropped
 * (`src/scaffold/outside-any-repository.ts`).
 */

import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noRepositoryAbove } from '../../src/scaffold/outside-any-repository.js';
import { suiteBase } from './suite-base.js';

/** Applies the guard to `env` in place: no repository above `root` is discoverable from below it. Idempotent. */
export function confineGitBelow(root: string, env: NodeJS.ProcessEnv = process.env): void {
  const ceiling = realpathSync.native(root);
  const existing = env['GIT_CEILING_DIRECTORIES'];
  const { set, unset } = noRepositoryAbove(ceiling, env);
  for (const name of unset) delete env[name];
  const { GIT_CEILING_DIRECTORIES: ceilings, ...config } = set;
  Object.assign(env, config);
  if (existing?.split(path.delimiter).includes(ceiling) !== true) env['GIT_CEILING_DIRECTORIES'] = ceilings;
}

/** The guard for the acceptance run: no repository above `$TMPDIR` or above the suite base. */
export function confineGitBelowAcceptanceRoots(env: NodeJS.ProcessEnv = process.env): void {
  confineGitBelow(tmpdir(), env);
  const base = suiteBase();
  if (base.relocated) confineGitBelow(base.dir, env);
}
