/**
 * The environment for a command run in a scaffold that is not a git repository yet (gco-devkit#1037).
 *
 * A scaffold's `pnpm install` runs lefthook's npm postinstall, which runs `lefthook install` in the directory the
 * install started in (`INIT_CWD`) and skips only when `CI` is set and `LEFTHOOK` is not. lefthook finds its repository
 * the way git does, walking up from that directory. With the scaffold not a repository yet, the walk reaches whatever
 * repository encloses it, the umbrella checkout or a devkit worktree, and lefthook overwrites that repository's
 * hooks with ones that run the scaffold's binary.
 *
 * `GIT_CEILING_DIRECTORIES` stops the walk at the scaffold: git, and lefthook through it, sees no repository, as when
 * nothing encloses the scaffold at all. `GIT_DIR` and `GIT_WORK_TREE` name a repository without any walk, so they are
 * removed. The guard is on git rather than on lefthook, so it holds for any install script that finds a repository.
 */

import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Variables to set over the inherited environment, and inherited variables to remove. */
export interface RunEnvironment {
  readonly set: Readonly<Record<string, string>>;
  readonly unset: readonly string[];
}

/** Git variables that name a repository directly, bypassing discovery. */
const REPOSITORY_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'] as const;

/** `dir` must exist. Any `GIT_CEILING_DIRECTORIES` already inherited stays, after this one. */
export function outsideAnyRepository(
  dir: string,
  inherited: NodeJS.ProcessEnv = process.env,
): RunEnvironment {
  const ceiling = path.dirname(realpathSync(dir));
  const existing = inherited['GIT_CEILING_DIRECTORIES'];
  return {
    set: {
      GIT_CEILING_DIRECTORIES:
        existing === undefined || existing === '' ? ceiling : `${ceiling}${path.delimiter}${existing}`,
    },
    unset: REPOSITORY_VARIABLES,
  };
}

/** `inherited` with `environment` applied. */
export function applyRunEnvironment(
  environment: RunEnvironment,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited, ...environment.set };
  for (const name of environment.unset) delete env[name];
  return env;
}
