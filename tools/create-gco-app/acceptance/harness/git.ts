/**
 * Real-git-repo helpers for the lefthook hook test protocol.
 *
 * The protocol tests each lefthook hook INDIVIDUALLY in a real git
 * repo: `git init`, commit a clean baseline, add a bare local remote for
 * `pre-push`. Then per hook — Fires / Blocks / No-op-safe / `stage_fixed` /
 * `commit-msg`. This module owns the git plumbing so the run lefthook test file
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
 * the run protocol asserts.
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
export function git(cwd: string, args: string[], timeout = 60_000): Promise<CommandResult> {
  return runCommand('git', args, { cwd, timeout });
}

/**
 * Turn an installed scaffold into a real git repo:
 *  - `git init` + a deterministic local identity (no global config touched),
 *  - a bare sibling repo registered as `origin` (so `pre-push` has a target),
 *  - one clean baseline commit of the whole scaffold, with hooks DISABLED for
 *    that commit (`--no-verify`) so the baseline itself never trips a hook,
 *  - `refs/remotes/origin/main` at that baseline, the base `i18n-scope` reads,
 *  - a checkout of {@link WORK_BRANCH}, branched off `main`,
 *  - `lefthook install` so the git hook scripts are wired.
 *
 * After this returns, `pre-commit` / `pre-push` / `commit-msg` are LIVE for
 * every subsequent `git commit` / `git push`.
 *
 * The branch matters. The scaffold now ships `prevent-commit-to-main` and
 * `prevent-push-to-main` as UNCONDITIONAL hooks, so a fixture left sitting on
 * `main` would have every later `git commit` in the run suite blocked by the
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
  await mustSucceed(git(worktree, ['config', 'user.email', 'acceptance@local.test']));
  await mustSucceed(git(worktree, ['config', 'commit.gpgsign', 'false']));
  await mustSucceed(git(worktree, ['remote', 'add', 'origin', bareRemote]));

  // Baseline commit — hooks off for THIS commit so the clean baseline lands
  // regardless of placeholder-readiness (gco-doctor would otherwise block it).
  await mustSucceed(git(worktree, ['add', '-A']));
  await mustSucceed(git(worktree, ['commit', '--no-verify', '-m', 'chore: baseline scaffold']));

  // `origin/main` at the baseline, as a clone would have it. The `i18n-scope`
  // commit-msg hook compares with it (`--base origin/main`) and fetches it when
  // it is missing, which the empty bare remote cannot answer, so without the ref
  // every hooked commit fails on the base instead of on the hook under test.
  // A local ref, not a push: `resetWorktree` empties the bare remote's heads.
  await mustSucceed(git(worktree, ['update-ref', 'refs/remotes/origin/main', 'HEAD']));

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
 * WITHOUT `node_modules`. That is what keeps its positive/negative pair affordable:
 * `full-multi-stack`'s `node_modules` is by far the largest thing in the tree.
 *
 * The baseline commit is `--no-verify` for the same reason `initGitScaffold`'s
 * is: hooks must not decide whether the fixture repo can be built at all.
 */
export async function initGitHistory(worktree: string): Promise<void> {
  await mustSucceed(git(worktree, ['init', '--initial-branch=main']));
  await mustSucceed(git(worktree, ['config', 'user.name', 'Acceptance Suite']));
  await mustSucceed(git(worktree, ['config', 'user.email', 'acceptance@local.test']));
  await mustSucceed(git(worktree, ['config', 'commit.gpgsign', 'false']));
  await mustSucceed(git(worktree, ['add', '-A']));
  await mustSucceed(git(worktree, ['commit', '--no-verify', '-m', 'chore: baseline scaffold']));
}

/** Clean up a git scaffold's bare remote (the worktree is its caller's copy). */
export async function cleanupGitScaffold(scaffold: GitScaffold): Promise<void> {
  await rm(scaffold.bareRemote, { recursive: true, force: true });
}

/**
 * Run a single lefthook hook in verbose mode WITHOUT committing — the protocol's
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
  return runCommand('pnpm', ['exec', 'lefthook', 'run', hook, '--verbose', '--force'], {
    cwd: worktree,
    timeout,
  });
}

/**
 * Run a single named command of a hook in isolation — `lefthook run <hook>
 * --command <name> --verbose`. Used to probe ONE hook command (e.g. just
 * `main-lint-code`) without firing its siblings.
 *
 * NOTE: the lefthook 2.x flag is `--command` (singular). `--force` is NOT
 * passed: the NO-OP-SAFE check needs lefthook's real "skip when nothing
 * in scope matches the glob" behavior (the staged set for pre-commit, the push
 * set for pre-push) — `--force` would defeat it. The FIRES
 * and STAGE_FIXED checks stage a glob-MATCHING file, so the command runs
 * naturally without `--force`.
 *
 * The exit code does NOT say whether the command skipped. lefthook ≤2.1.12
 * exits 0 for a skip and for a misspelt name alike; ≥2.1.14
 * (evilmartians/lefthook#1512) exits 1 for both. Read a skip with
 * {@link lefthookSkipVerdict} and the exit with {@link lefthookNoOpExitAccepted}.
 */
export function lefthookRunCommand(
  worktree: string,
  hook: string,
  command: string,
  timeout = 6 * 60_000,
): Promise<CommandResult> {
  return runCommand('pnpm', ['exec', 'lefthook', 'run', hook, '--command', command, '--verbose'], {
    cwd: worktree,
    timeout,
  });
}

/**
 * The reasons lefthook prints when a job's `glob:` leaves it nothing to run.
 * Which one appears depends on the job and the hook (a pre-push job reports
 * push files), not on the lefthook version. Any other `(skip)` reason
 * (`settings`, a `skip:` rule, a merge) is not a glob skip.
 */
const GLOB_SKIP_REASONS = [
  'no files for inspection',
  'no matching staged files',
  'no matching push files',
] as const;

/** Whether a NO-OP-SAFE run shows the named job skipped on its glob. */
export interface LefthookSkipVerdict {
  readonly skipped: boolean;
  /**
   * The glob-skip reason lefthook printed for this job. Null when it printed
   * none: no skip, or lefthook ≥2.3, which prints no skip line at all.
   */
  readonly reason: (typeof GLOB_SKIP_REASONS)[number] | null;
}

// SGR colour sequences. lefthook colours its separators even off a TTY.
const ANSI_SGR = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, 'g');

function stripAnsi(output: string): string {
  return output.replace(ANSI_SGR, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Did lefthook skip THIS job because its glob matched nothing?
 *
 * lefthook ≤2.2 prints the skip line `│  <name> (skip) <reason>`. The match is
 * anchored on both sides of the name, so a sibling whose name contains it
 * (`main-format-extra`) does not count, and it requires one of
 * {@link GLOB_SKIP_REASONS}. The skip line does not name the hook;
 * {@link lefthookNoOpExitAccepted} does.
 *
 * lefthook ≥2.3 moved skips into its end-of-run table, which a `--command` run
 * that only skipped never prints: its whole verdict is exit 1 with exactly the
 * #1512 line for this job and hook. A misspelt name prints the same line, so
 * that alone does not prove the job exists. The same spec's FIRES or NO-OP-SAFE
 * control row does: that row runs the same name on a matching file.
 */
export function lefthookSkipVerdict(
  exitCode: number,
  output: string,
  name: string,
  hook: string,
): LefthookSkipVerdict {
  const line = new RegExp(
    `^(?:│)?[ \\t]*${escapeRegExp(name)} \\(skip\\) (${GLOB_SKIP_REASONS.map(escapeRegExp).join('|')})[ \\t]*$`,
    'mu',
  ).exec(stripAnsi(output));
  const reason = (line?.[1] ?? null) as LefthookSkipVerdict['reason'];
  if (reason !== null) return { skipped: true, reason };
  return { skipped: exitCode === 1 && only1512Line(output, name, hook), reason: null };
}

/** The output's only `Error:` line is the #1512 line for this job and hook. */
function only1512Line(output: string, name: string, hook: string): boolean {
  const errors = stripAnsi(output)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('Error:'));
  return errors.length === 1 && errors[0] === lefthook1512Line(name, hook);
}

/**
 * The line lefthook ≥2.1.14 (evilmartians/lefthook#1512) prints, and exits 1
 * on, when the job `--command` named only skipped.
 */
export function lefthook1512Line(name: string, hook: string): string {
  return `Error: failed to run the hook: no job matching ${name} found in hook "${hook}"`;
}

/**
 * Is a NO-OP-SAFE run's exit what a skip produces? Exit 0 (lefthook ≤2.1.12),
 * or exit 1 whose only line starting `Error:` is the #1512 line for this job
 * and hook (≥2.1.14). Anything else — another code, a #1512 line naming another
 * job or hook, or a second `Error:` line before or after it — is a failure, not
 * a skip. Only lines starting `Error:` are counted; that is enough because the
 * caller also requires the job's own glob-skip line, which a job that ran never
 * prints.
 */
export function lefthookNoOpExitAccepted(
  exitCode: number,
  output: string,
  name: string,
  hook: string,
): boolean {
  if (exitCode === 0) return true;
  return exitCode === 1 && only1512Line(output, name, hook);
}

/** `git add` specific files (relative to the worktree). */
export function gitStage(worktree: string, files: string[]): Promise<CommandResult> {
  return git(worktree, ['add', ...files]);
}

/**
 * Attempt a real `git commit` — hooks LIVE. Returns the result without
 * throwing; the "Blocks" assertion checks `exitCode !== 0`.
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
 * Returns the result without throwing; the "Blocks" assertion checks
 * `exitCode !== 0`.
 */
export function gitPush(worktree: string, timeout = 8 * 60_000): Promise<CommandResult> {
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

/** What {@link withUnpushedCommit} built, for the callback to assert against. */
export interface UnpushedCommitFixture {
  /** HEAD before the fixture ran; the upstream sits here, and `finally` returns here. */
  readonly baseline: string;
}

/**
 * Run `probe` with the checked-out branch's upstream at the baseline and ONE
 * unpushed commit on top of it, carrying exactly `files` — then put the repo back.
 *
 * A pre-push job reads the push set, not the index: `git diff HEAD @{push}`.
 * With no upstream, lefthook falls back to every file in HEAD (`git ls-tree -r`),
 * so a glob-filtered pre-push job RUNS whatever is staged — that is how the
 * `api-quality` and `main-page-weight` NO-OP-SAFE rows passed with the job
 * running (gco-devkit#557). This fixture gives the push set a known content.
 *
 * Built without running a hook: the bare origin FETCHES the branch from the
 * worktree (a push would run the pre-push hook under test), and the commit is
 * `--no-verify`, like the baseline, because pre-commit hooks are not the subject.
 * The push set is read back before `probe` runs, and must be exactly `files`.
 *
 * The hazard is this commit and upstream surviving into the next row, which
 * `resetWorktree`'s `reset --hard HEAD` would keep. So `finally` resets the
 * branch to the baseline and puts the upstream, the tracking ref and the bare
 * ref back to what they were before (deleting any the fixture created), and
 * fails if HEAD did not return. Every restore step runs even if an earlier one
 * fails, and a restore failure never hides the probe's own error: it is thrown
 * only when the probe succeeded, and logged otherwise. The reset is logged for
 * the run's evidence.
 */
export async function withUnpushedCommit<T>(
  worktree: string,
  files: Readonly<Record<string, string>>,
  probe: (fixture: UnpushedCommitFixture) => Promise<T>,
): Promise<T> {
  const baseline = (await mustSucceed(git(worktree, ['rev-parse', 'HEAD']))).stdout.trim();
  const branch = (
    await mustSucceed(git(worktree, ['symbolic-ref', '--short', 'HEAD']))
  ).stdout.trim();
  const bare = (await mustSucceed(git(worktree, ['remote', 'get-url', 'origin']))).stdout.trim();
  const tracking = `refs/remotes/origin/${branch}`;
  const bareRef = `refs/heads/${branch}`;
  // What to restore. An absent ref or upstream reads back as null.
  const readRef = async (repo: string, ref: string): Promise<string | null> => {
    const r = await git(repo, ['rev-parse', '--verify', '--quiet', ref]);
    return r.exitCode === 0 ? r.stdout.trim() : null;
  };
  const priorTracking = await readRef(worktree, tracking);
  const priorBare = await readRef(bare, bareRef);
  const upstreamRead = await git(worktree, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  ]);
  const priorUpstream = upstreamRead.exitCode === 0 ? upstreamRead.stdout.trim() : null;

  let probeFailed = false;
  try {
    await mustSucceed(git(bare, ['fetch', worktree, `${bareRef}:${bareRef}`]));
    await mustSucceed(git(worktree, ['fetch', 'origin', `${bareRef}:${tracking}`]));
    await mustSucceed(git(worktree, ['branch', `--set-upstream-to=origin/${branch}`]));
    const paths = Object.keys(files);
    for (const [relPath, content] of Object.entries(files)) {
      await writeWorktreeFile(worktree, relPath, content);
    }
    await mustSucceed(git(worktree, ['add', '--', ...paths]));
    await mustSucceed(
      git(worktree, ['commit', '--no-verify', '-m', 'test: unpushed-commit fixture']),
    );
    const pushSet = (
      await mustSucceed(git(worktree, ['diff', '--name-only', '@{push}', 'HEAD']))
    ).stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .sort();
    if (JSON.stringify(pushSet) !== JSON.stringify([...paths].sort())) {
      throw new Error(
        `unpushed-commit fixture: the push set is ${JSON.stringify(pushSet)}, ` +
          `expected exactly ${JSON.stringify([...paths].sort())}`,
      );
    }
    return await probe({ baseline });
  } catch (error) {
    probeFailed = true;
    throw error;
  } finally {
    const failures: string[] = [];
    const step = async (what: string, run: Promise<CommandResult>): Promise<void> => {
      const r = await run;
      if (r.exitCode !== 0)
        failures.push(`${what} (exit ${String(r.exitCode)}): ${r.output.trim()}`);
    };
    await step('reset --hard baseline', git(worktree, ['reset', '--hard', baseline]));
    const currentUpstream = await git(worktree, ['config', `branch.${branch}.merge`]);
    if (priorUpstream !== null) {
      await step(
        'restore upstream',
        git(worktree, ['branch', `--set-upstream-to=${priorUpstream}`]),
      );
    } else if (currentUpstream.exitCode === 0) {
      await step('drop upstream', git(worktree, ['branch', '--unset-upstream']));
    }
    await step(
      'restore tracking ref',
      priorTracking === null
        ? git(worktree, ['update-ref', '-d', tracking])
        : git(worktree, ['update-ref', tracking, priorTracking]),
    );
    await step(
      'restore bare ref',
      priorBare === null
        ? git(bare, ['update-ref', '-d', bareRef])
        : git(bare, ['update-ref', bareRef, priorBare]),
    );
    const head = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
    console.log(`[unpushed-commit fixture] reset: HEAD=${head} baseline=${baseline}`);
    if (head !== baseline) failures.push(`HEAD is ${head}, not the baseline ${baseline}`);
    if (failures.length > 0) {
      const message = `unpushed-commit fixture: restore failed — ${failures.join('; ')}`;
      if (probeFailed) console.error(message);
      // A throw here would replace the probe's own error; only throw when there is none.
      else throw new Error(message);
    }
  }
}

/**
 * The staged set (`git diff --cached --name-only`), sorted. NO-OP-SAFE reads it
 * back before the run: an empty staged set skips every globbed job with the same
 * line a non-matching one does, so a failed `git add` would read as a pass.
 */
export async function stagedPaths(worktree: string): Promise<string[]> {
  return (await mustSucceed(git(worktree, ['diff', '--cached', '--name-only']))).stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .sort();
}

/**
 * Read whether a path is currently STAGED in the index (`git diff --cached
 * --name-only`). The `stage_fixed` assertion uses this to confirm a
 * `--fix`-hook re-staged the file it auto-corrected.
 */
export async function isStaged(worktree: string, relPath: string): Promise<boolean> {
  const result = await git(worktree, ['diff', '--cached', '--name-only']);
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
export async function stagedContent(worktree: string, relPath: string): Promise<string> {
  const result = await git(worktree, ['show', `:${relPath}`]);
  return result.stdout;
}

/** Throw with full output if a git/lefthook step that MUST succeed did not. */
async function mustSucceed(resultPromise: Promise<CommandResult>): Promise<CommandResult> {
  const result = await resultPromise;
  if (result.exitCode !== 0) {
    throw new Error(
      `git scaffold setup step failed (exit ${result.exitCode}): ` +
        `${result.command}\n${result.output}`,
    );
  }
  return result;
}
