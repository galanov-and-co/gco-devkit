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
 * all, and git exports them to hooks, `!` aliases and `rebase --exec`, so they are removed.
 *
 * Config passed to this command by `git -c` (`GIT_CONFIG_PARAMETERS`, which git exports to the same commands) or
 * through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` reaches the scaffold's own repository. A
 * `core.hooksPath` in it would send the initial commit through, and lefthook's install into, the hooks it names, so
 * that one key is dropped. The rest, an identity the commit needs under `user.useConfigOnly` among it, is passed on.
 * git itself reads the entries (`git config --list --show-scope -z`, scope `command`), following includes, so an
 * included file's `core.hooksPath` is dropped too. It reads them in an empty directory of its own with no repository
 * above it discoverable, so what it reads is the passed config alone, whatever repository encloses the scaffold.
 * The include keys are not passed on, their entries are: git evaluates an `includeIf` where it reads, and the
 * scaffold's own git would match a `gitdir:` that the read did not. The rest goes on as
 * `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`, with `GIT_CONFIG_PARAMETERS` removed. If git cannot read the passed config,
 * or no directory for the read can be made, all of it is removed.
 *
 * Config from the user's own files, global or system, is theirs and reaches the scaffold as it reaches any of their
 * repositories, a `core.hooksPath` there included.
 *
 * The guard holds for every script that finds its repository through git; one that walks the directories for a
 * `.git` of its own is not stopped.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';

/** Variables to set over the inherited environment, and inherited variables to remove. */
export interface RunEnvironment {
  readonly set: Readonly<Record<string, string>>;
  readonly unset: readonly string[];
}

/** Git variables that name a repository, or its index, directly, bypassing discovery. Always removed. */
const REPOSITORY_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE'] as const;

/**
 * Every inherited git variable the guard removes or replaces: those that name a repository or its index, and those
 * that pass config from the command that started this one.
 */
export const INHERITED_GIT_VARIABLES = [...REPOSITORY_VARIABLES, 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'] as const;

/** Keys of passed config that are not passed on: the hooks path, and the include keys whose entries are. */
function isDropped(key: string): boolean {
  const lower = key.toLowerCase();
  return lower === 'core.hookspath' || lower === 'include.path' || lower.startsWith('includeif.');
}

/**
 * The config passed to this command by `git -c` or `GIT_CONFIG_COUNT`, as git reads it, without the dropped keys;
 * `undefined` when git cannot read it. No git is run when neither variable is set.
 */
function passedConfig(inherited: NodeJS.ProcessEnv): [string, string][] | undefined {
  if (!inherited['GIT_CONFIG_PARAMETERS'] && !inherited['GIT_CONFIG_COUNT']) return [];
  let cwd: string | undefined;
  let listing: string;
  try {
    // An empty directory with its parent as the ceiling: git finds no repository, so it reads no repository's config.
    // One that cannot be made, `$TMPDIR` missing or unwritable, is a read that failed.
    cwd = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'cga-passed-config-')));
    // Only the `command` scope is kept, so the user's files are not read at all.
    const env: NodeJS.ProcessEnv = {
      ...inherited,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CEILING_DIRECTORIES: path.dirname(cwd),
    };
    for (const name of REPOSITORY_VARIABLES) delete env[name];
    listing = execFileSync('git', ['config', '--list', '--show-scope', '-z'], {
      cwd,
      env,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  } finally {
    // A directory left behind costs nothing; a removal error must not replace the result.
    if (cwd !== undefined) {
      try {
        rmSync(cwd, { recursive: true, force: true });
      } catch {
        // Left in `$TMPDIR`.
      }
    }
  }
  // `<scope>\0<key>\n<value>\0`, or `<scope>\0<key>\0` for a key given with no value, which git reads as true.
  const fields = listing.split('\0');
  const entries: [string, string][] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] !== 'command') continue;
    const entry = fields[i + 1] ?? '';
    const newline = entry.indexOf('\n');
    const [key, value] = newline === -1 ? [entry, 'true'] : [entry.slice(0, newline), entry.slice(newline + 1)];
    if (!isDropped(key)) entries.push([key, value]);
  }
  return entries;
}

/**
 * No repository above `ceiling` is discoverable from below it, and no passed `core.hooksPath` reaches it. `ceiling`
 * must be an existing real path as the filesystem spells it: git compares it with the working directory byte for
 * byte. Any `GIT_CEILING_DIRECTORIES` already inherited stays, after this one.
 */
export function noRepositoryAbove(ceiling: string, inherited: NodeJS.ProcessEnv = process.env): RunEnvironment {
  const existing = inherited['GIT_CEILING_DIRECTORIES'];
  const passed = passedConfig(inherited) ?? [];
  return {
    set: {
      GIT_CEILING_DIRECTORIES:
        existing === undefined || existing === '' ? ceiling : `${ceiling}${path.delimiter}${existing}`,
      ...(passed.length === 0
        ? {}
        : {
            GIT_CONFIG_COUNT: String(passed.length),
            ...Object.fromEntries(
              passed.flatMap(([key, value], n) => [
                [`GIT_CONFIG_KEY_${n}`, key],
                [`GIT_CONFIG_VALUE_${n}`, value],
              ]),
            ),
          }),
    },
    unset: [...REPOSITORY_VARIABLES, 'GIT_CONFIG_PARAMETERS', ...(passed.length === 0 ? ['GIT_CONFIG_COUNT'] : [])],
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

/**
 * `command` as one POSIX shell line run in `environment`, for an operator to copy: `env -u … NAME=value command`.
 * The config passed to this process is left out, both variables removed instead: the line is typed later, in a shell
 * of its own, and the install it names needs none of it (lefthook's postinstall finds no repository there). Printed,
 * a value such as an `http.extraheader` token would sit in the terminal.
 */
export function shellLine(environment: RunEnvironment, command: string): string {
  const unset = [...new Set([...environment.unset, 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'])].map(
    (name) => `-u ${name}`,
  );
  const set = Object.entries(environment.set)
    .filter(([name]) => !name.startsWith('GIT_CONFIG_'))
    .map(([name, value]) => `${name}=${shellQuote(value)}`);
  return ['env', ...unset, ...set, command].join(' ');
}
