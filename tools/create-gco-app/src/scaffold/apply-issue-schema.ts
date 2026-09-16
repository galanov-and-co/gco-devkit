/**
 * Close the work-tracking schema's drift for a newly scaffolded repository
 * (plan phase 7, step 7.6).
 *
 * ── Dry run by default ───────────────────────────────────────────────────────
 * `issues schema apply` is additive-only and prints the plan it would carry out; only
 * `--apply` writes. This runs the dry form unless the invoking `gh` login carries the
 * `project` scope — the scope every creation in the plan needs — so a scaffold never
 * mutates the organization's shared vocabulary on a credential that was not meant for it.
 *
 * ── Every outcome is reported, and every one names the fallback ──────────────
 * Each outcome returns one line the `create` command prints, and each names the fallback:
 * the daily verify job REPORTS a repository created without this step — it never creates —
 * so `issues schema apply --apply`, run once the repository exists, is the fix. That fallback
 * is what makes a dry-run default safe: nothing is silently missing, it is merely red
 * tomorrow, and the operator is told who closes it. SUCCESS NAMES IT TOO, because a clean
 * `--apply` still leaves the new repository's labels uncreated; see the timing below.
 *
 * This never throws and never fails the scaffold. A project whose labels are not yet
 * created is a working project; a `create` that aborts after writing the tree is not.
 *
 * ── The timing, stated plainly ───────────────────────────────────────────────
 * The scaffolder has no `gh repo create` — it runs `git init` and leaves pushing to the
 * operator (`portfolio/how-to/configure-new-project.md`). So this runs at the only moment
 * the scaffolder makes a repository at all, which is BEFORE the GitHub repository exists.
 * For the label half that means the new repository's labels stay uncreated until the operator
 * runs `issues schema apply --apply` after pushing. The next daily verify REPORTS the gap and
 * does not close it: `gco-issues-schema-verify.yml` declares `apply` with `default: false` and
 * documents that callers pass true on `workflow_dispatch` alone, so every scheduled run leaves
 * it false. Saying the daily job closes this would name a mechanism that does not exist.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** The `gh` scope every creation `schema apply` plans needs. */
export const REQUIRED_SCOPE = 'project';

/** The sentence every outcome line ends with. */
export const FALLBACK =
  'The daily `issues schema verify` job REPORTS a repository created without this — it never ' +
  'creates — so `pnpm exec issues schema apply --apply`, run once the repository exists, is the fix.';

export interface CommandOutcome {
  readonly exitCode: number;
  readonly output: string;
}

/** Runs one command and reports its exit code rather than throwing. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  cwd: string,
) => Promise<CommandOutcome>;

const defaultRunner: CommandRunner = async (file, args, cwd) => {
  try {
    const { stdout, stderr } = await execFileAsync(file, [...args], { cwd });
    return { exitCode: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      exitCode: typeof failure.code === 'number' ? failure.code : 1,
      output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` || (failure.message ?? ''),
    };
  }
};

export interface ApplyIssueSchemaResult {
  /** Whether `issues schema apply` was invoked at all. */
  readonly ran: boolean;
  /** Whether it was invoked with `--apply` (i.e. allowed to write). */
  readonly applied: boolean;
  /** Whether the step closed cleanly. False for every reported problem. */
  readonly ok: boolean;
  /** The line the `create` command prints. Always names the fallback. */
  readonly message: string;
}

/** `Token scopes: 'gist', 'project', …` → does the login carry `project`? */
export function hasRequiredScope(authStatus: string): boolean {
  const line = /Token scopes:(.*)$/m.exec(authStatus)?.[1];
  if (line === undefined) return false;
  return line
    .split(',')
    .map((scope) => scope.trim().replace(/^'|'$/g, ''))
    .includes(REQUIRED_SCOPE);
}

export interface ApplyIssueSchemaOptions {
  readonly projectRoot: string;
  /** Injected in tests; defaults to a real `execFile`. */
  readonly run?: CommandRunner;
}

/**
 * Run `issues schema apply` for the new repository, dry by default.
 *
 * @returns what happened and the single line to print. Never rejects.
 */
export async function applyIssueSchema(
  options: ApplyIssueSchemaOptions,
): Promise<ApplyIssueSchemaResult> {
  const { projectRoot } = options;
  const run = options.run ?? defaultRunner;

  const auth = await run('gh', ['auth', 'status'], projectRoot);
  if (auth.exitCode !== 0) {
    return {
      ran: false,
      applied: false,
      ok: false,
      message:
        `issues schema apply: skipped — \`gh auth status\` exited ${auth.exitCode}, so the ` +
        `schema was neither planned nor applied. ${FALLBACK}`,
    };
  }

  const applied = hasRequiredScope(auth.output);
  const result = await run(
    'pnpm',
    ['exec', 'issues', 'schema', 'apply', ...(applied ? ['--apply'] : [])],
    projectRoot,
  );

  if (result.exitCode !== 0) {
    return {
      ran: true,
      applied,
      ok: false,
      message:
        `issues schema apply${applied ? ' --apply' : ' (dry run)'}: exited ` +
        `${result.exitCode}. ${FALLBACK}\n${result.output.trimEnd()}`,
    };
  }

  return {
    ran: true,
    applied,
    ok: true,
    message: applied
      ? `issues schema apply --apply: the drift it could see is closed. THIS repository's ` +
        `labels are not part of that — it does not exist on GitHub yet, so \`schema apply\` ` +
        `cannot reach it. ${FALLBACK}`
      : `issues schema apply: dry run only — the \`gh\` login carries no \`${REQUIRED_SCOPE}\` ` +
        `scope, so nothing was written. ${FALLBACK}`,
  };
}
