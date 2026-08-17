/**
 * Contract §11's three git helpers — `keep`, `drop`, `log` — and the `git lfs`
 * assert.
 *
 * The binding rule (decisions.md §10, phase-5-git-helpers.md): **a helper may
 * only do what git already does, and it prints the git command it ran.** None
 * of them holds a state file; every fact they need is read from git or from
 * `readManifest()`, contract §6's only manifest parser. `log`'s join of commits
 * to runs is the single, deliberate exception — it is the one thing git cannot
 * do alone.
 *
 * Five defects an earlier specification carried are fixed here, and each is
 * load-bearing rather than tidiness:
 *
 * 1. **The `-m` order is subject, then the overflow body, then the trailer
 *    block last.** git parses trailers out of the *final* paragraph only, so an
 *    overflow paragraph after the trailers makes every `Run:` line unparseable
 *    and empties `log`'s join with no error at all.
 * 2. **Every trailer line goes in one `-m`, newline-separated.** A repeated
 *    `-m` puts each line in its own paragraph, and git then reads only the last
 *    one — silently dropping every run but one from the join.
 * 3. **Both the add and the commit are path-scoped** to the study directory.
 *    `git add -A -- <studyDir>` scopes only the *staging*; a bare `git commit`
 *    then commits the whole index, sweeping whatever the maintainer had staged
 *    elsewhere into a `chore(media-lab):` commit carrying a `Verdict:` trailer.
 * 4. **`<why>` is sanitised before anything is staged.** A commitlint abort
 *    fires on `commit-msg`, which is *after* `git add -A` has staged the study,
 *    leaving a staged tree the helper does not own and would not clean up.
 * 5. **`drop` restores `run.config.ts` *and* `in/`, path-scoped, never `out/`,
 *    and commits before it restores.** A rejected experiment often changed a
 *    plate or a crop, the objects are the record of what was tried, and a
 *    discarded experiment that leaves no trace is re-trodden two hours later.
 */

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

import { ExitCode, MediaLabError } from './errors.js';
import { foldManifest, readManifest, summariseCost } from './output.js';
import type { ManifestRecord } from './output.js';
import { UsageError } from './run.js';

// ---------------------------------------------------------------------------
// The git seam
// ---------------------------------------------------------------------------

/** One completed `git` invocation. */
export interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

/**
 * The seam every helper reaches git through.
 *
 * It exists so a test can assert *that* a helper shells out — the shape
 * phase-5-git-helpers.md mandates — without every test needing a repository.
 * The behavioural tests still build real repositories, because an argv
 * assertion cannot tell a commit carrying twenty `Run:` trailers from one
 * carrying one.
 */
export interface GitRunner {
  run(args: readonly string[], options?: { cwd?: string }): GitResult;
}

/**
 * The environment variable that makes **every** pathspec this module passes a
 * literal path rather than a glob — and it is a data-loss guard, not a nicety.
 *
 * git reads a pathspec containing `*`, `?` or `[` as a glob. A study directory
 * named `study[1]` therefore makes `<studyRel>/run.config.ts` a *pattern*, and
 * the reach is not theoretical: with a study at `lab/study[1]/` and a sibling
 * `lab/study1/` holding an uncommitted edit,
 * `git restore --source=HEAD -- 'lab/study[1]/run.config.ts'` **reverts the
 * sibling and destroys that edit**. That is `drop`, the one command in this tool
 * that discards work, reaching outside the directory §11 spends three paragraphs
 * scoping it to. `warnAboutChangesElsewhere` could not see it coming either: its
 * filter is a literal `startsWith`, so it compared by different rules than the
 * command it warns about and stayed silent.
 *
 * **It is set once here rather than as a `:(literal)` prefix per pathspec**,
 * because there are four sites today — the add, the commit, `ls-tree` and the
 * restore — and a fifth added later would silently opt out of a per-site
 * convention. One choke point cannot be forgotten. The cost of the env form is
 * that the flag is invisible in the printed command, which the binding rule says
 * an operator must be able to retype; {@link formatCommand} pays it back by
 * printing the assignment inline, so the printed line is both faithful and
 * pasteable.
 */
const LITERAL_PATHSPECS = 'GIT_LITERAL_PATHSPECS';

/** The real runner: `spawnSync('git', …)`, never a shell, never a glob. */
export function createGitRunner(): GitRunner {
  return {
    run(args: readonly string[], options?: { cwd?: string }): GitResult {
      const result = spawnSync('git', [...args], {
        cwd: options?.cwd,
        encoding: 'utf8',
        env: { ...process.env, [LITERAL_PATHSPECS]: '1' },
        // No shell: every argument here is data — a `<why>` the operator typed,
        // a path, a trailer block — and a shell would re-parse all of it.
        shell: false,
      });

      if (result.error !== undefined) {
        return { status: 127, stdout: '', stderr: result.error.message };
      }

      return {
        status: result.status ?? 127,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
      };
    },
  };
}

/** Where a helper's prose goes. */
export interface GitHelperIo {
  /** The command's answer, and the git command it ran — stdout. */
  out: (message: string) => void;
  /** Warnings and skipped-restore reasons — stderr. */
  err: (message: string) => void;
}

/** Everything one helper invocation is parameterised by. */
export interface GitHelperOptions {
  /** The resolved study directory (contract §1's `--study` order is the CLI's). */
  studyDir: string;
  /** The operator's reason, sanitised before anything is staged. */
  why: string;
  io: GitHelperIo;
  /** Defaults to {@link createGitRunner}. */
  git?: GitRunner;
}

// ---------------------------------------------------------------------------
// 5.1 — sanitising `<why>` against every commitlint rule `nightale` enforces
// ---------------------------------------------------------------------------

/**
 * The fixed conventional-commit prefix, 18 characters.
 *
 * It is fixed rather than sanitised because `type-enum` is a **closed** list
 * (severity 2) — there is no sanitisation of a free-form `<why>` that produces
 * a valid type, so the helper supplies one.
 */
export const COMMIT_PREFIX = 'chore(media-lab): ';

/** `header-max-length` from `config-conventional`. */
export const HEADER_MAX_LENGTH = 100;

/** `body-max-line-length` from `nightale/commitlint.config.js`. */
export const BODY_MAX_LINE_LENGTH = 150;

/** What is left of the header for `<why>` once the prefix has been paid for. */
export const SUBJECT_MAX_LENGTH = HEADER_MAX_LENGTH - COMMIT_PREFIX.length;

/** A `<why>` split into the header's subject and the body lines it overflowed into. */
export interface SanitisedWhy {
  /** The subject, without {@link COMMIT_PREFIX}. At most {@link SUBJECT_MAX_LENGTH}. */
  subject: string;
  /** The overflow, wrapped at {@link BODY_MAX_LINE_LENGTH}. Empty when the subject fit. */
  bodyLines: string[];
}

/**
 * Contract §11's sanitisation, run **before anything is staged**.
 *
 * A failure throws a `UsageError` — contract §1's exit 2 — because a `<why>`
 * that commitlint would reject is a property of the command line, decided
 * before the study is touched. The alternative is what §11 describes: the
 * `commit-msg` hook aborts *after* `git add -A -- <studyDir>` has staged the
 * whole study, and the helper leaves a mess it does not own.
 *
 * Every rule below is one `nightale` really enforces; `--no-verify` is not an
 * option, so nothing here can be skipped by the helper either.
 */
export function sanitiseWhy(why: string): SanitisedWhy {
  // Newlines and tabs fold to spaces: a header is one line by construction, and
  // a `<why>` pasted out of an editor would otherwise put its second line into
  // the body where git reads trailers.
  const normalised = stripTrailingStops(why.replace(/\s+/g, ' ').trim());

  if (normalised === '') {
    throw new UsageError(
      'the <why> is empty after sanitisation (commitlint `subject-empty`). A commit describes what was ' +
        'tried, so give it one — e.g. media-lab keep "warm palette, 3 plates".',
    );
  }

  // `subject-case: [2, 'never', ['pascal-case', 'upper-case']]`. commitlint's
  // upper-case test is `value === value.toUpperCase()`, so a `<why>` with no
  // lower-case letter at all — "WARM PALETTE", and also "123" — trips it.
  if (normalised === normalised.toUpperCase()) {
    throw new UsageError(
      `the <why> "${normalised}" is upper-case, which commitlint's \`subject-case\` bans. Write it in ` +
        'ordinary sentence case without a leading capital — e.g. "warm palette, 3 plates".',
    );
  }

  if (isPascalOrTitleCase(normalised)) {
    throw new UsageError(
      `the <why> "${normalised}" is Pascal-Case or Title Case, which commitlint's \`subject-case\` bans ` +
        '(contract §11 names "Warm Palette, 3 Plates" as one that aborts). Lower-case the leading words.',
    );
  }

  if (normalised.length <= SUBJECT_MAX_LENGTH) return { subject: normalised, bodyLines: [] };

  const cut = splitAt(normalised, SUBJECT_MAX_LENGTH);
  // Truncation can expose a period that was mid-sentence a moment ago, and
  // `subject-full-stop` does not care where it came from.
  const subject = stripTrailingStops(cut.head);
  if (subject === '') {
    throw new UsageError(
      `the <why> has nothing usable in its first ${String(SUBJECT_MAX_LENGTH)} characters, which is all ` +
        `commitlint's \`header-max-length: ${String(HEADER_MAX_LENGTH)}\` leaves once the fixed ` +
        `"${COMMIT_PREFIX.trim()}" prefix is paid for.`,
    );
  }

  return { subject, bodyLines: wrapLines(cut.rest, BODY_MAX_LINE_LENGTH) };
}

/** Strips trailing whitespace and full stops (`subject-full-stop: never`). */
function stripTrailingStops(value: string): string {
  return value.replace(/[\s.]+$/u, '');
}

/**
 * Does this read as Pascal-Case or Title Case?
 *
 * commitlint's own `pascal-case` test is `value === upperFirst(camelCase(value))`,
 * which catches `WarmPalette3Plates` but *not* the spaced form. Contract §11
 * names `"Warm Palette, 3 Plates"` as a string that must abort, so this is
 * deliberately the broader test: every word carrying a letter starts
 * upper-case. It refuses a superset of what commitlint refuses, which is the
 * safe direction — over-refusing costs the operator one retyped word, while
 * under-refusing aborts the hook *after* the study has been staged.
 */
function isPascalOrTitleCase(value: string): boolean {
  const words = value.split(' ').filter((word) => /\p{L}/u.test(word));
  if (words.length === 0) return false;

  return words.every((word) => {
    const letter = /\p{L}/u.exec(word)?.[0] ?? '';

    return letter !== '' && letter === letter.toUpperCase() && letter !== letter.toLowerCase();
  });
}

/** Splits at a word boundary at or before `limit`, falling back to a hard cut. */
function splitAt(value: string, limit: number): { head: string; rest: string } {
  const window = value.slice(0, limit + 1);
  const boundary = window.lastIndexOf(' ');
  if (boundary > 0) {
    return { head: value.slice(0, boundary), rest: value.slice(boundary + 1) };
  }

  return { head: value.slice(0, limit), rest: value.slice(limit) };
}

/** Wraps prose at `limit`, splitting a word longer than the limit rather than breaching it. */
function wrapLines(value: string, limit: number): string[] {
  const lines: string[] = [];
  let rest = value.trim();

  while (rest.length > limit) {
    const cut = splitAt(rest, limit);
    lines.push(cut.head);
    rest = cut.rest.trim();
  }

  if (rest !== '') lines.push(rest);

  return lines;
}

// ---------------------------------------------------------------------------
// The repository context, and §11's refusal conditions (5.4)
// ---------------------------------------------------------------------------

interface GitContext {
  git: GitRunner;
  io: GitHelperIo;
  /** The worktree root, realpath-resolved. */
  repoRoot: string;
  /** The study directory, realpath-resolved. */
  studyDir: string;
  /** The study directory relative to {@link repoRoot} — how git names it. */
  studyRel: string;
}

/**
 * Resolves the repository the study lives in, or refuses.
 *
 * **§11's three refusal conditions are `E_NO_REPO`, exit 3** — the thirteenth
 * named code, ruled into §1's table on 2026-08-16. All are preconditions:
 * neither helper has read a manifest, staged a path or run a commit by the time
 * they fire, so this is *refused to start* and not §1's residual exit 1.
 *
 * It reached the table the way the closed table intends. §11 mandated the
 * refusal, this phase found no row for it, **reported the gap rather than
 * inventing a code**, and shipped the interim as a plain `Error` that `cli.ts`'s
 * `report()` mapped to exit 1 under §1's residual clause. §1 now carries the
 * row, so the interim is gone and the code is the contract's.
 *
 * The missing-study-directory throw below is deliberately **not** `E_NO_REPO`:
 * it is not one of §11's three conditions, and from the CLI it is unreachable —
 * `resolveStudyDir` has already established that `run.config.ts` exists there.
 */
function resolveContext(options: {
  studyDir: string;
  io: GitHelperIo;
  git?: GitRunner;
}): GitContext {
  const git = options.git ?? createGitRunner();

  let studyDir: string;
  try {
    studyDir = realpathSync(options.studyDir);
  } catch {
    throw new Error(
      `the study directory ${options.studyDir} does not exist, so no git repository can contain it. ` +
        'Pass --study DIR, set $MEDIA_LAB_STUDY, or run the command from the study directory.',
    );
  }

  const top = git.run(['rev-parse', '--show-toplevel'], { cwd: studyDir });
  if (top.status !== 0 || top.stdout.trim() === '') {
    throw new MediaLabError(
      'E_NO_REPO',
      `${studyDir} is not inside a git repository, and this helper is a shell over git — the commit is ` +
        'the step (decisions.md §2). Run `git init` in the repository the study lives in, or point ' +
        '--study at a study inside one.',
      ExitCode.Refused,
    );
  }

  const repoRoot = realpathSync(top.stdout.trim());
  const studyRel = path.relative(repoRoot, studyDir);

  // **Two different facts, two different messages.** These shared one branch and
  // one sentence, which made the root case say something plainly false: a study
  // that *is* the repository root was told it "is not inside the git repository
  // at <itself>". Both still refuse — see each message for why — but a refusal
  // that misdescribes the tree sends the operator to fix the wrong thing.
  if (studyRel === '') {
    throw new MediaLabError(
      'E_NO_REPO',
      `${studyDir} is the root of the git repository, not a directory inside it. Every command these ` +
        'helpers run is path-scoped to the study (contract §11), and the pathspec for the root is the ' +
        'empty string — `git add -A -- \'\'` scopes nothing, so the scoping §11 relies on would silently ' +
        'become repository-wide. Put the study in a subdirectory, e.g. media-lab/study/.',
      ExitCode.Refused,
    );
  }

  if (studyRel.startsWith('..')) {
    throw new MediaLabError(
      'E_NO_REPO',
      `${studyDir} is not inside the git repository at ${repoRoot}. The helpers scope every command to ` +
        'the study directory, which must therefore be a path within the repository.',
      ExitCode.Refused,
    );
  }

  return { git, io: options.io, repoRoot, studyDir, studyRel: toPosix(studyRel) };
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

/** Runs git at the repository root, printing the command first (the binding rule). */
function runPrinted(context: GitContext, args: readonly string[]): GitResult {
  context.io.out(`$ ${formatCommand(args)}`);

  return context.git.run(args, { cwd: context.repoRoot });
}

/**
 * Renders an argv the way an operator would retype it — the point of printing
 * it.
 *
 * **The `GIT_LITERAL_PATHSPECS=1` assignment is part of the command, so it is
 * printed as part of the command.** Without it the printed line would be a
 * command that behaves *differently* from the one that ran, on exactly the
 * study directories the variable exists to protect — and the binding rule
 * (decisions.md §10) is that the helper "prints the git command it ran", not one
 * that resembles it. In the shell assignment form it stays a single pasteable
 * line, and it teaches the operator the flag their own `git restore` needs when
 * they step back further than one commit (§11).
 */
function formatCommand(args: readonly string[]): string {
  return [`${LITERAL_PATHSPECS}=1`, 'git', ...args].map(quoteArgument).join(' ');
}

function quoteArgument(argument: string): string {
  if (argument.includes('\n')) {
    // The `$'…'` form is what contract §11 itself writes the trailer block as,
    // and it is what an operator can paste back into a shell.
    return `$'${argument.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
  }
  if (argument === '' || /[\s"'$`\\*?|&;<>()[\]{}]/u.test(argument)) {
    return `'${argument.replace(/'/g, `'\\''`)}'`;
  }

  return argument;
}

/**
 * §11's warn-don't-refuse: changes **elsewhere** in the repository are named and
 * proceeded past.
 *
 * The study lives inside a live product repository, so refusing on unrelated
 * churn makes the helper unusable — and it protects nothing, because the add
 * and the commit are both path-scoped to the study directory.
 */
function warnAboutChangesElsewhere(context: GitContext): void {
  // `--untracked-files=all`: the default collapses an untracked directory to
  // `src/`, so the warning would name a directory rather than the files in it —
  // and the operator is being told what will *not* be committed.
  //
  // **`-c core.quotePath=false`, because the filter below compares raw bytes.**
  // Under the default, `status --porcelain` C-quotes any path with a non-ASCII
  // byte — `media-lab/studié/in/a.png` comes back as
  // `"media-lab/stud\303\251/in/a.png"`. Stripping the surrounding quotes is not
  // enough: the escapes remain, so the study's own files fail the prefix test
  // and get reported to the operator as "changes elsewhere that will NOT be
  // committed" — about the very files the command is committing. Turning the
  // quoting off removes the class rather than adding an unescaper that has to
  // stay in step with git's.
  const status = context.git.run(
    ['-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=all'],
    { cwd: context.repoRoot },
  );
  if (status.status !== 0) return;

  const elsewhere = status.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.slice(3))
    // A rename reads `old -> new`; the destination is the interesting half.
    .map((entry) => entry.split(' -> ').at(-1) ?? entry)
    .map((entry) => entry.replace(/^"|"$/gu, ''))
    .filter((entry) => entry !== context.studyRel && !entry.startsWith(`${context.studyRel}/`));

  if (elsewhere.length === 0) return;

  context.io.err(
    `warning: ${String(elsewhere.length)} change(s) outside ${context.studyRel} are present and will ` +
      `NOT be committed — the add and the commit are both path-scoped (contract §11): ` +
      `${elsewhere.slice(0, 10).join(', ')}${elsewhere.length > 10 ? ', …' : ''}`,
  );
}

// ---------------------------------------------------------------------------
// The `Run:` trailer set (contract §11, via §6's only manifest parser)
// ---------------------------------------------------------------------------

interface TrailerRuns {
  /** The runs whose manifest records the pre-commit HEAD. */
  runIds: string[];
}

/**
 * Contract §11: `keep` and `drop` "write one `Run:` trailer per `runId` whose
 * manifest records the pre-commit HEAD".
 *
 * plan.md's Definition of Done adds the other half — *warn* rather than drop a
 * run whose `gitSha` matches no reachable pre-commit HEAD. The two are
 * reconcilable and both are implemented: the trailer set is the contract's
 * (`gitSha === HEAD`), and a run excluded from it is warned about **only when
 * its `gitSha` is not a commit reachable from HEAD**. A run recorded against an
 * earlier reachable commit is not an anomaly — it belongs to the commit it ran
 * against, which is the whole reason §11 joins on trailers rather than on
 * `gitSha` — so it is excluded silently.
 *
 * **A run that carries the pre-commit HEAD *and* some other sha gets its trailer
 * and no warning**, by the `continue` below. That is a deliberate reading of a
 * DoD line phrased per-sha: the warning exists to tell the operator that a run
 * "gets no `Run:` trailer on this commit", and a run in this state is getting
 * one. Warning anyway would name a run that `media-lab log` will join
 * perfectly well, training the operator to ignore the warning that matters —
 * the run with no trailer at all. The set is per-run because the trailer is.
 */
function trailerRuns(context: GitContext, headSha: string): TrailerRuns {
  const records = readManifest(context.studyDir, undefined, { warn: context.io.err });

  const shasByRun = new Map<string, Set<string>>();
  for (const record of records) {
    const id = record.runId;
    if (typeof id !== 'string' || id === '') continue;
    const shas = shasByRun.get(id) ?? new Set<string>();
    shas.add(typeof record.gitSha === 'string' ? record.gitSha : 'unknown');
    shasByRun.set(id, shas);
  }

  const runIds: string[] = [];
  for (const [id, shas] of [...shasByRun.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (headSha !== '' && shas.has(headSha)) {
      runIds.push(id);
      continue;
    }

    const unreachable = [...shas].filter((sha) => !isReachable(context, sha, headSha));
    if (unreachable.length > 0) {
      context.io.err(
        `warning: run ${id} records gitSha ${unreachable.join(', ')}, which is not a commit reachable ` +
          'from HEAD. It gets no Run: trailer on this commit — contract §11 writes one per run recorded ' +
          'against the pre-commit HEAD — so `media-lab log` will not join it to any commit.',
      );
    }
  }

  return { runIds };
}

/** Is `sha` a real commit reachable from `headSha`? */
function isReachable(context: GitContext, sha: string, headSha: string): boolean {
  if (sha === '' || headSha === '' || !/^[0-9a-f]{7,40}$/u.test(sha)) return false;

  return (
    context.git.run(['merge-base', '--is-ancestor', sha, headSha], { cwd: context.repoRoot })
      .status === 0
  );
}

// ---------------------------------------------------------------------------
// 5.1 / 5.2 — the commit both helpers write
// ---------------------------------------------------------------------------

type Verdict = 'keep' | 'drop';

/**
 * Stages and commits the study, path-scoped at both steps.
 *
 * The `-m` order is contract §11's, and it is the whole point of this function:
 * **subject, then the overflow body if any, then the trailer block last**, with
 * every trailer line inside that one `-m`.
 */
function commitStudy(context: GitContext, verdict: Verdict, why: SanitisedWhy): void {
  const headSha = readHead(context);
  const { runIds } = trailerRuns(context, headSha);

  warnAboutChangesElsewhere(context);

  const trailerBlock = [`Verdict: ${verdict}`, ...runIds.map((id) => `Run: ${id}`)].join('\n');
  const messages = [
    '-m',
    `${COMMIT_PREFIX}${why.subject}`,
    ...(why.bodyLines.length > 0 ? ['-m', why.bodyLines.join('\n')] : []),
    '-m',
    trailerBlock,
  ];

  const add = runPrinted(context, ['add', '-A', '--', context.studyRel]);
  if (add.status !== 0) {
    throw new Error(`git add failed: ${add.stderr.trim() || add.stdout.trim()}`);
  }

  const commit = runPrinted(context, ['commit', ...messages, '--', context.studyRel]);
  if (commit.status !== 0) {
    throw new Error(
      `git commit failed: ${commit.stderr.trim() || commit.stdout.trim()}. Nothing outside ` +
        `${context.studyRel} was committed — both the add and the commit are path-scoped.`,
    );
  }

  context.io.out(commit.stdout.trim());
}

/** HEAD **before** the commit — the sha the trailer set is computed against. */
function readHead(context: GitContext): string {
  const head = context.git.run(['rev-parse', 'HEAD'], { cwd: context.repoRoot });

  return head.status === 0 ? head.stdout.trim() : '';
}

/**
 * `keep "<why>"` — commit the study as a step worth keeping (contract §11).
 *
 * Sanitisation runs first and throws before a single path is staged.
 */
export function keep(options: GitHelperOptions): void {
  const why = sanitiseWhy(options.why);
  const context = resolveContext(options);

  commitStudy(context, 'keep', why);
}

/**
 * `drop "<why>"` — commit the rejected experiment, **then** restore the inputs
 * to `<last keep>` (contract §11).
 *
 * The order is not an implementation detail: a discarded experiment that leaves
 * no trace is one re-trodden two hours later, so the commit records what was
 * tried before the tree is rewound. The restore takes `run.config.ts` and `in/`
 * only — `out/` stays as the record of what was produced — and it is left
 * **unstaged**, so the reverted config is visible in `git diff` before the next
 * run.
 */
export function drop(options: GitHelperOptions): void {
  const why = sanitiseWhy(options.why);
  const context = resolveContext(options);

  commitStudy(context, 'drop', why);
  restoreToLastKeep(context);
}

/**
 * `<last keep>` and the restore, with §11's two skip cases — each printing why
 * and skipping rather than failing.
 */
function restoreToLastKeep(context: GitContext): void {
  const found = runPrinted(context, ['log', '-1', '--format=%H', '--grep=^Verdict: keep']);
  const lastKeep = found.status === 0 ? found.stdout.trim() : '';

  if (lastKeep === '') {
    context.io.err(
      'note: no prior commit carries a `Verdict: keep` trailer, so there is no <last keep> to restore ' +
        `${context.studyRel}/run.config.ts and ${context.studyRel}/in/ from. The drop was committed; ` +
        'the working tree is unchanged.',
    );

    return;
  }

  const paths = [`${context.studyRel}/run.config.ts`, `${context.studyRel}/in/`].filter((target) =>
    existsInCommit(context, lastKeep, target),
  );

  if (paths.length === 0) {
    context.io.err(
      `note: the last keep ${lastKeep} predates the study directory — neither ` +
        `${context.studyRel}/run.config.ts nor ${context.studyRel}/in/ exists in it, and \`git restore\` ` +
        'would fail on the pathspec. The drop was committed; the working tree is unchanged.',
    );

    return;
  }

  const restore = runPrinted(context, ['restore', `--source=${lastKeep}`, '--', ...paths]);
  if (restore.status !== 0) {
    throw new Error(
      `git restore from ${lastKeep} failed: ${restore.stderr.trim() || restore.stdout.trim()}. The drop ` +
        'is committed; the working tree was not rewound.',
    );
  }
}

/** Does `target` exist in `commit`? A directory pathspec is matched recursively. */
function existsInCommit(context: GitContext, commit: string, target: string): boolean {
  const listed = context.git.run(['ls-tree', '--name-only', '-r', commit, '--', target], {
    cwd: context.repoRoot,
  });

  return listed.status === 0 && listed.stdout.trim() !== '';
}

// ---------------------------------------------------------------------------
// 5.3 — log
// ---------------------------------------------------------------------------

/** Unit separator — a byte no commit subject or trailer value carries. */
const FIELD_SEPARATOR = '\u001f';
/** Record separator, so a multi-line subject cannot split a row. */
const RECORD_SEPARATOR = '\u001e';

interface CommitRow {
  shortSha: string;
  subject: string;
  verdict: string;
  runIds: string[];
}

/**
 * `log` — `git log`, joined to the manifests on the `Run:` trailers.
 *
 * **The join is on the trailers, never on `gitSha`.** The loop is *edit → run →
 * look → keep*, so at run time HEAD is the previous commit and the tree is
 * dirty: every run between two commits records the same `gitSha`, and joining
 * on it attributes each run to the commit it ran *against*.
 *
 * A commit with no `Run:` trailer prints without run data rather than failing —
 * the repository holds ordinary commits too.
 */
export function log(options: Omit<GitHelperOptions, 'why'>): void {
  const context = resolveContext(options);

  const format =
    `--format=%h${FIELD_SEPARATOR}%s${FIELD_SEPARATOR}` +
    `%(trailers:key=Verdict,valueonly,separator=%x2C)${FIELD_SEPARATOR}` +
    `%(trailers:key=Run,valueonly,separator=%x2C)${RECORD_SEPARATOR}`;

  const result = runPrinted(context, ['log', '--abbrev=4', format]);
  if (result.status !== 0) {
    throw new Error(`git log failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }

  const recordsByRun = groupRecordsByRun(context);

  for (const row of parseCommitRows(result.stdout)) {
    context.io.out(formatRow(row, recordsByRun));
  }
}

/** Every manifest record in the study, grouped by `runId` — one `readManifest()` call. */
function groupRecordsByRun(context: GitContext): Map<string, ManifestRecord[]> {
  const grouped = new Map<string, ManifestRecord[]>();
  for (const record of readManifest(context.studyDir, undefined, { warn: context.io.err })) {
    const id = record.runId;
    if (typeof id !== 'string' || id === '') continue;
    const bucket = grouped.get(id) ?? [];
    bucket.push(record);
    grouped.set(id, bucket);
  }

  return grouped;
}

function parseCommitRows(stdout: string): CommitRow[] {
  return stdout
    .split(RECORD_SEPARATOR)
    .map((chunk) => chunk.replace(/^\n/u, ''))
    .filter((chunk) => chunk.trim() !== '')
    .map((chunk) => {
      const [shortSha = '', subject = '', verdict = '', runs = ''] = chunk.split(FIELD_SEPARATOR);

      return {
        shortSha,
        subject,
        verdict: verdict.trim(),
        runIds: runs
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id !== ''),
      };
    });
}

/**
 * One log line, in phase-5-git-helpers.md's sample format, plus the attempt
 * count plan.md's Definition of Done requires.
 *
 * Cost is summed over **records** (a key's attempts are each a real charge),
 * while attempts are read off the **fold** — contract §6: "sum `costUsd` across
 * a key's records to get what the key cost; read `ms` and `attempts` from the
 * last record alone".
 *
 * The failure count uses §6's stated predicate — `outcome`, never `error`. A
 * `refusalExhausted` skip row is a genuine failure carrying `error: null`, so
 * `error !== null` would report a permanently refusing key as fine.
 */
function formatRow(row: CommitRow, recordsByRun: Map<string, ManifestRecord[]>): string {
  const parts = [row.shortSha, row.subject.padEnd(52)];
  if (row.verdict !== '') parts.push(`Verdict: ${row.verdict.split(',')[0] ?? ''}`);

  if (row.runIds.length === 0) return parts.join('  ').trimEnd();

  const records = row.runIds.flatMap((id) => recordsByRun.get(id) ?? []);
  const folded = [...foldManifest(records).values()];
  const attempts = folded.reduce(
    (total, record) => total + (typeof record.attempts === 'number' ? record.attempts : 0),
    0,
  );
  const failures = folded.filter(
    (record) => record.outcome !== 'ok' && record.outcome !== 'cached',
  ).length;
  const cost = summariseCost(records);

  parts.push(`${String(row.runIds.length)} run${row.runIds.length === 1 ? '' : 's'}`);
  parts.push(`${String(attempts)} attempts`);
  if (failures > 0) parts.push(`${String(failures)} failed`);
  // §6: a run whose rows were billed but carry no amount prints a blank cost
  // column rather than a zero, which would understate a real bill.
  parts.push(
    cost.totalUsd === 0 && cost.unknownCostCount > 0
      ? '$ —'
      : `$${cost.totalUsd.toFixed(2)}${cost.unknownCostCount > 0 ? '+?' : ''}`,
  );

  return parts.join('  ');
}

// ---------------------------------------------------------------------------
// 5.5 — the `git lfs` assert
// ---------------------------------------------------------------------------

/**
 * Contract §1's `E_NO_LFS`, exit 3 — asserted for `run`, `keep` and `drop`, and
 * **not** for the read-only commands, which touch no LFS content. A blanket
 * assert makes the offline half of the tool unusable until LFS is installed.
 *
 * **`run --dry-run` is excluded too**, per §1's row: it "writes no object and
 * stages nothing, exactly as the `E_NO_CREDENTIAL` row is scoped". The exclusion
 * lives at the call site in `cli.ts`, because `--dry-run` is a property of the
 * command line and this function is the check itself, not its scope.
 */
export function assertGitLfs(options: { git?: GitRunner } = {}): void {
  const git = options.git ?? createGitRunner();
  const result = git.run(['lfs', 'version']);

  if (result.status !== 0) {
    throw new MediaLabError(
      'E_NO_LFS',
      'git lfs is not installed, and this command stages or writes LFS-tracked content — the study’s ' +
        '`in/` and `out/objects/` are LFS patterns (contract §4), so committing without it stores pointer ' +
        'files that no clone can resolve. Install it (`brew install git-lfs && git lfs install`) and retry. ' +
        'The read-only commands — sheet, show, grades import and log — run without it.',
      ExitCode.Refused,
    );
  }
}
