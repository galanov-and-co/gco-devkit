/**
 * Close the work-tracking schema's drift for a newly scaffolded repository
 * (plan phase 7, step 7.6).
 *
 * ── Always a dry run, never `--apply` ────────────────────────────────────────
 * `issues schema apply` is additive-only and prints the plan it would carry out; only
 * `--apply` writes. This step NEVER passes it, whatever scopes the invoking `gh` login
 * carries. The reason is the timing below: `schema apply` is scoped to the organization and
 * every non-archived repository in it, and the tree just scaffolded is in that set only once
 * it has been pushed — which this command does not do. So `--apply` here could never create
 * a single label in the repository being scaffolded, and could only write to OTHER
 * repositories, on the scaffolding operator's personal credential, as a side effect of
 * running `create-gco-app`. A preview is the whole of what this step can honestly offer
 * (gco-devkit#444).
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
import { applyRunEnvironment, type RunEnvironment } from './outside-any-repository.js';

const execFileAsync = promisify(execFile);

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
  environment?: RunEnvironment,
) => Promise<CommandOutcome>;

const defaultRunner: CommandRunner = async (file, args, cwd, environment) => {
  try {
    const env = environment === undefined ? process.env : applyRunEnvironment(environment);
    const { stdout, stderr } = await execFileAsync(file, [...args], { cwd, env });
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
  /** Whether the step closed cleanly. False for every reported problem. */
  readonly ok: boolean;
  /** The line the `create` command prints. Always names the fallback. */
  readonly message: string;
}

export interface ApplyIssueSchemaOptions {
  readonly projectRoot: string;
  /** Injected in tests; defaults to a real `execFile`. */
  readonly run?: CommandRunner;
  /**
   * Applied over the inherited environment for both commands. `pnpm exec` installs first when the dependencies
   * are out of date, so lefthook's postinstall can run here (gco-devkit#839).
   */
  readonly environment?: RunEnvironment;
}

/**
 * Run `issues schema apply` for the new repository. Always a dry run.
 *
 * @returns what happened and the single line to print. Never rejects.
 */
export async function applyIssueSchema(
  options: ApplyIssueSchemaOptions,
): Promise<ApplyIssueSchemaResult> {
  const { projectRoot } = options;
  const run = options.run ?? defaultRunner;

  const { environment } = options;
  const auth = await run('gh', ['auth', 'status'], projectRoot, environment);
  if (auth.exitCode !== 0) {
    return {
      ran: false,
      ok: false,
      message:
        `issues schema apply: skipped — \`gh auth status\` exited ${auth.exitCode}, so the ` +
        `schema was neither planned nor applied. ${FALLBACK}`,
    };
  }

  const result = await run('pnpm', ['exec', 'issues', 'schema', 'apply'], projectRoot, environment);

  if (result.exitCode !== 0) {
    return {
      ran: true,
      ok: false,
      message:
        `issues schema apply (dry run): exited ${result.exitCode}. ${FALLBACK}\n` +
        result.output.trimEnd(),
    };
  }

  return {
    ran: true,
    ok: true,
    message:
      `issues schema apply: dry run only — this step never writes, because it runs before ` +
      `THIS repository exists on GitHub and \`schema apply\` would reach only the others. ` +
      FALLBACK,
  };
}

/**
 * How the `create` command should render one outcome: which log level, and what the
 * outro says.
 *
 * SEPARATED FROM THE CLI SO IT CAN BE TESTED. This step never aborts the scaffold, so
 * its output is the whole of its signal, and until this existed the branch deciding
 * that signal was reached by no test at all — the plan's own review recorded the print
 * path as covered by nothing. A pure function is testable without driving the prompt
 * library, and the CLI is left with nothing but the rendering.
 */
export function reportFor(result: ApplyIssueSchemaResult, projectName: string): {
  /** `error` is a finding about the store; `warn` is a gap in the machine. */
  readonly level: 'info' | 'warn' | 'error';
  readonly outro: string;
} {
  if (result.ok) {
    return { level: 'info', outro: `Done! Run: cd ${projectName}` };
  }
  if (result.ran) {
    return {
      level: 'error',
      outro:
        `Created at ${projectName}, but the work-tracking schema step reported a ` +
        `problem — see the error above. Run: cd ${projectName}`,
    };
  }
  return {
    level: 'warn',
    outro:
      `Created at ${projectName}. The work-tracking schema was not checked — see ` +
      `the warning above. Run: cd ${projectName}`,
  };
}
