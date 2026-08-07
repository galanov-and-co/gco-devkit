/**
 * Real-git-repo helpers for the §6.5 lefthook hook test protocol.
 *
 * §6.5 requires each lefthook hook to be tested INDIVIDUALLY in a real git
 * repo: `git init`, commit a clean baseline, add a bare local remote for
 * `pre-push`. Then per hook — Fires / Blocks / No-op-safe / `stage_fixed` /
 * `commit-msg`. This module owns the git plumbing so the T3 lefthook test file
 * stays focused on the per-hook assertions.
 *
 * Everything here runs `git` / `pnpm lefthook` as real subprocesses inside an
 * already-installed scaffold copy (lefthook is a scaffold devDependency).
 */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runCommand } from './exec.js';
import type { CommandResult } from './exec.js';

/**
 * The branch every fixture works on after {@link initGitScaffold}.
 *
 * A `test/` prefix is one of the conventional-commit prefixes `portfolio/rules/git.md`
 * §2 allows, so the guards must leave it alone — which is exactly the NO-OP leg
 * the T3 protocol asserts.
 */
export const WORK_BRANCH = 'test/acceptance';

/** A scaffold turned into a real git repo with a bare remote (for pre-push). */
export interface GitScaffold {
  /** The working tree — the installed scaffold copy. */
  readonly worktree: string;
  /** A bare repo used as `origin` so `git push` has somewhere to go. */
  readonly bareRemote: string;
}

/** Run a git command in `cwd`; never throws on non-zero (caller asserts). */
export function git(
  cwd: string,
  args: string[],
  timeout = 60_000,
): Promise<CommandResult> {
  return runCommand('git', args, { cwd, timeout });
}

/**
 * Turn an installed scaffold into a real git repo:
 *  - `git init` + a deterministic local identity (no global config touched),
 *  - a bare sibling repo registered as `origin` (so `pre-push` has a target),
 *  - one clean baseline commit of the whole scaffold, with hooks DISABLED for
 *    that commit (`--no-verify`) so the baseline itself never trips a hook,
 *  - a checkout of {@link WORK_BRANCH}, branched off `main`,
 *  - `lefthook install` so the git hook scripts are wired.
 *
 * After this returns, `pre-commit` / `pre-push` / `commit-msg` are LIVE for
 * every subsequent `git commit` / `git push`.
 *
 * The branch matters. The scaffold now ships `prevent-commit-to-main` and
 * `prevent-push-to-main` as UNCONDITIONAL hooks, so a fixture left sitting on
 * `main` would have every later `git commit` in the T3 suite blocked by the
 * guard rather than by the hook under test — `commitlint` and `gco-doctor`
 * would fail for the wrong reason, and their "Blocks" assertions would pass
 * vacuously. Branching after the baseline is the fix.
 *
 * Note what is deliberately NOT done: the guard is given no escape hatch, no
 * env override and no harness-only exemption. An escape hatch the harness sets
 * is a guard the harness never actually tests. Tests that need the guard to
 * fire switch back to `main` themselves via {@link gitSwitchToMain}.
 */
export async function initGitScaffold(worktree: string): Promise<GitScaffold> {
  const bareRemote = path.join(path.dirname(worktree), '__bare_origin.git');
  await mkdir(bareRemote, { recursive: true });
  await mustSucceed(git(bareRemote, ['init', '--bare', '--initial-branch=main']));

  await mustSucceed(git(worktree, ['init', '--initial-branch=main']));
  // Repo-local identity only — never mutate the host's global git config.
  await mustSucceed(git(worktree, ['config', 'user.name', 'Acceptance Suite']));
  await mustSucceed(
    git(worktree, ['config', 'user.email', 'acceptance@local.test']),
  );
  await mustSucceed(git(worktree, ['config', 'commit.gpgsign', 'false']));
  await mustSucceed(
    git(worktree, ['remote', 'add', 'origin', bareRemote]),
  );

  // Baseline commit — hooks off for THIS commit so the clean baseline lands
  // regardless of placeholder-readiness (gco-doctor would otherwise block it).
  await mustSucceed(git(worktree, ['add', '-A']));
  await mustSucceed(
    git(worktree, [
      'commit',
      '--no-verify',
      '-m',
      'chore: baseline scaffold',
    ]),
  );

  // Leave the fixture on a feature branch, not `main` — see the doc comment.
  await mustSucceed(git(worktree, ['switch', '-c', WORK_BRANCH]));

  // Wire lefthook's git hook scripts. `lefthook install` is idempotent.
  await mustSucceed(
    runCommand('pnpm', ['exec', 'lefthook', 'install'], {
      cwd: worktree,
      timeout: 60_000,
    }),
  );

  return { worktree, bareRemote };
}

/**
 * Turn a scaffold copy into a real git repo carrying ONE baseline commit — and
 * nothing else.
 *
 * Deliberately NOT `initGitScaffold`. That one additionally creates a bare
 * `origin` (so `pre-push` has a target) and runs `pnpm exec lefthook install`,
 * which needs the scaffold's `node_modules`. A check whose subject is the
 * COMMITTED GRAPH rather than the hooks — `scan:secrets:history`, the mode every
 * CI secret-scan gate runs — needs neither, so it can run against a copy made
 * WITHOUT `node_modules`. That is what keeps its Phase-2/Phase-3 pair affordable:
 * `full-multi-stack`'s `node_modules` is by far the largest thing in the tree.
 *
 * The baseline commit is `--no-verify` for the same reason `initGitScaffold`'s
 * is: hooks must not decide whether the fixture repo can be built at all.
 */
export async function initGitHistory(worktree: string): Promise<void> {
  await mustSucceed(git(worktree, ['init', '--initial-branch=main']));
  await mustSucceed(git(worktree, ['config', 'user.name', 'Acceptance Suite']));
  await mustSucceed(
    git(worktree, ['config', 'user.email', 'acceptance@local.test']),
  );
  await mustSucceed(git(worktree, ['config', 'commit.gpgsign', 'false']));
  await mustSucceed(git(worktree, ['add', '-A']));
  await mustSucceed(
    git(worktree, ['commit', '--no-verify', '-m', 'chore: baseline scaffold']),
  );
}

/** Clean up a git scaffold's bare remote (the worktree is its caller's copy). */
export async function cleanupGitScaffold(scaffold: GitScaffold): Promise<void> {
  await rm(scaffold.bareRemote, { recursive: true, force: true });
}

/**
 * Run a single lefthook hook in verbose mode WITHOUT committing — the §6.5
 * "Fires" probe. `lefthook run <hook> --verbose --force` executes the hook's
 * commands against currently-staged files and prints which commands ran.
 *
 * `--force` skips lefthook's own "is this hook enabled / skip-rules" gating so
 * the run is deterministic; `--verbose` makes the per-command execution visible
 * for the "it ran" assertion.
 */
export function lefthookRun(
  worktree: string,
  hook: string,
  timeout = 6 * 60_000,
): Promise<CommandResult> {
  return runCommand(
    'pnpm',
    ['exec', 'lefthook', 'run', hook, '--verbose', '--force'],
    { cwd: worktree, timeout },
  );
}

/**
 * Run a single named command of a hook in isolation — `lefthook run <hook>
 * --command <name> --verbose`. Used to probe ONE hook command (e.g. just
 * `main-lint-code`) without firing its siblings.
 *
 * NOTE: the lefthook 2.x flag is `--command` (singular). `--force` is NOT
 * passed: the §6.5 NO-OP-SAFE check needs lefthook's real "skip when no
 * glob-matching staged file" behavior — `--force` would defeat it. The FIRES
 * and STAGE_FIXED checks stage a glob-MATCHING file, so the command runs
 * naturally without `--force`.
 */
export function lefthookRunCommand(
  worktree: string,
  hook: string,
  command: string,
  timeout = 6 * 60_000,
): Promise<CommandResult> {
  return runCommand(
    'pnpm',
    ['exec', 'lefthook', 'run', hook, '--command', command, '--verbose'],
    { cwd: worktree, timeout },
  );
}

/** `git add` specific files (relative to the worktree). */
export function gitStage(
  worktree: string,
  files: string[],
): Promise<CommandResult> {
  return git(worktree, ['add', ...files]);
}

/**
 * Attempt a real `git commit` — hooks LIVE. Returns the result without
 * throwing; the §6.5 "Blocks" assertion checks `exitCode !== 0`.
 */
export function gitCommit(
  worktree: string,
  message: string,
  timeout = 8 * 60_000,
): Promise<CommandResult> {
  return git(worktree, ['commit', '-m', message], timeout);
}

/**
 * Attempt a real `git push` to the bare `origin` — `pre-push` hooks LIVE.
 * Returns the result without throwing; the §6.5 "Blocks" assertion checks
 * `exitCode !== 0`.
 */
export function gitPush(
  worktree: string,
  timeout = 8 * 60_000,
): Promise<CommandResult> {
  // Pushes whichever branch is checked out. Hardcoding `main` here would push
  // the wrong ref after initGitScaffold branches, and would mask
  // `prevent-push-to-main` by never pushing from `main` at all.
  return git(worktree, ['push', '-u', 'origin', 'HEAD'], timeout);
}

/**
 * Switch the fixture back to `main`, for the tests whose subject IS the branch
 * guard. Every other test stays on {@link WORK_BRANCH}.
 */
export function gitSwitchToMain(worktree: string): Promise<CommandResult> {
  return git(worktree, ['switch', 'main']);
}

/** Switch the fixture back to the ordinary working branch. */
export function gitSwitchToWorkBranch(worktree: string): Promise<CommandResult> {
  return git(worktree, ['switch', WORK_BRANCH]);
}

/** Write a file under the worktree, creating parent dirs as needed. */
export async function writeWorktreeFile(
  worktree: string,
  relPath: string,
  content: string,
): Promise<void> {
  const abs = path.join(worktree, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf-8');
}

/**
 * Read whether a path is currently STAGED in the index (`git diff --cached
 * --name-only`). The §6.5 `stage_fixed` assertion uses this to confirm a
 * `--fix`-hook re-staged the file it auto-corrected.
 */
export async function isStaged(
  worktree: string,
  relPath: string,
): Promise<boolean> {
  const result = await git(worktree, [
    'diff',
    '--cached',
    '--name-only',
  ]);
  const staged = result.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return staged.includes(relPath);
}

/**
 * Read the working-tree content of a path via `git show :<path>` (the STAGED
 * blob). Used by `stage_fixed` to confirm the staged content is the fixed one.
 */
export async function stagedContent(
  worktree: string,
  relPath: string,
): Promise<string> {
  const result = await git(worktree, ['show', `:${relPath}`]);
  return result.stdout;
}

/** Throw with full output if a git/lefthook step that MUST succeed did not. */
async function mustSucceed(
  resultPromise: Promise<CommandResult>,
): Promise<CommandResult> {
  const result = await resultPromise;
  if (result.exitCode !== 0) {
    throw new Error(
      `git scaffold setup step failed (exit ${result.exitCode}): ` +
        `${result.command}\n${result.output}`,
    );
  }
  return result;
}
