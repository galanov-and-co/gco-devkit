/**
 * The environment for a command run in a scaffold that is not a git repository yet, or that must reach only its own
 * repository (gco-devkit#1037).
 *
 * A scaffold's `pnpm install` runs lefthook's npm postinstall, which runs `lefthook install` in the directory the
 * install started in (`INIT_CWD`) and skips only when `CI` is set and `LEFTHOOK` is not. lefthook finds its repository
 * through git, which walks up from that directory. With the scaffold not a repository yet, the walk reaches whatever
 * repository encloses it, the umbrella checkout or a devkit worktree, and lefthook overwrites that repository's
 * hooks with ones that run the scaffold's binary. pnpm 11 also installs before a `pnpm run` or `pnpm exec` whenever
 * it finds the dependencies out of date (`verifyDepsBeforeRun`), so any pnpm command can reach the postinstall.
 *
 * `GIT_CEILING_DIRECTORIES` stops the walk before the scaffold's parent: git, and lefthook through it, sees no
 * repository above the scaffold, as when nothing encloses it at all. A repository the scaffold itself is stays found.
 * `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` and `GIT_INDEX_FILE` name a repository or its index with no walk at
 * all, and git exports them to hooks, `!` aliases and `rebase --exec`, so they are removed. So are
 * `GIT_CONFIG_PARAMETERS`, which `git -c` exports to the same commands, and `GIT_CONFIG_COUNT`, without which git
 * reads no `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`: config passed that way reaches the scaffold's own repository,
 * and a `core.hooksPath` in it sends the initial commit through, and lefthook's install into, the hooks it names.
 * The guard holds for every script that finds its repository through git; one that walks the directories for a
 * `.git` of its own is not stopped.
 */

import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Variables to set over the inherited environment, and inherited variables to remove. */
export interface RunEnvironment {
  readonly set: Readonly<Record<string, string>>;
  readonly unset: readonly string[];
}

/**
 * Inherited git variables a scaffold's commands must not see: those that name a repository, or its index, directly,
 * bypassing discovery, and those that pass config from the command that started this one.
 */
export const INHERITED_GIT_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
] as const;

/**
 * No repository above `ceiling` is discoverable from below it. `ceiling` must be a real path as the filesystem
 * spells it: git compares it with the working directory byte for byte. Any `GIT_CEILING_DIRECTORIES` already
 * inherited stays, after this one.
 */
export function noRepositoryAbove(ceiling: string, inherited: NodeJS.ProcessEnv = process.env): RunEnvironment {
  const existing = inherited['GIT_CEILING_DIRECTORIES'];
  return {
    set: {
      GIT_CEILING_DIRECTORIES:
        existing === undefined || existing === '' ? ceiling : `${ceiling}${path.delimiter}${existing}`,
    },
    unset: INHERITED_GIT_VARIABLES,
  };
}

/**
 * No repository but `dir` itself is discoverable from `dir`. `dir` must exist. The real path comes from the
 * filesystem (`realpathSync.native`), so a caller's spelling in another letter case still names the ceiling git
 * compares with: on a case-insensitive volume `/users/x` opens `/Users/x`, and git would walk past a ceiling spelt
 * the caller's way.
 */
export function outsideAnyRepository(dir: string, inherited: NodeJS.ProcessEnv = process.env): RunEnvironment {
  return noRepositoryAbove(path.dirname(realpathSync.native(dir)), inherited);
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

/** Quotes `value` for a POSIX shell. */
function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** `command` as one POSIX shell line run in `environment`, for an operator to copy: `env -u … NAME=value command`. */
export function shellLine(environment: RunEnvironment, command: string): string {
  const unset = environment.unset.map((name) => `-u ${name}`);
  const set = Object.entries(environment.set).map(([name, value]) => `${name}=${shellQuote(value)}`);
  return ['env', ...unset, ...set, command].join(' ');
}
