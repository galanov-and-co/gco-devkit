import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isMediaLabError } from '../src/errors.js';
import {
  BODY_MAX_LINE_LENGTH,
  COMMIT_PREFIX,
  HEADER_MAX_LENGTH,
  SUBJECT_MAX_LENGTH,
  assertGitLfs,
  createGitRunner,
  drop,
  keep,
  log,
  sanitiseWhy,
} from '../src/git.js';
import type { GitRunner } from '../src/git.js';
import type { ManifestRecord } from '../src/output.js';
import { UsageError } from '../src/run.js';

// ---------------------------------------------------------------------------
// A real repository, per test. Contract §11's helpers are shells over git, so
// every behavioural assertion here is made against real `git log`, `git show`,
// `git status` and `git interpret-trailers` output rather than against the
// argv the helper assembled — an argv assertion cannot tell a commit that
// carries twenty `Run:` trailers from one that carries one.
// ---------------------------------------------------------------------------

let repoRoot: string;
let studyDir: string;
let io: { out: string[]; err: string[] };

/** The helpers' io seam, capturing both streams for assertion. */
function makeIo(): { out: (message: string) => void; err: (message: string) => void } {
  return {
    out: (message: string): void => {
      io.out.push(message);
    },
    err: (message: string): void => {
      io.err.push(message);
    },
  };
}

function git(args: readonly string[], cwd: string = repoRoot): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Media Lab Test',
      GIT_AUTHOR_EMAIL: 'media-lab@example.invalid',
      GIT_COMMITTER_NAME: 'Media Lab Test',
      GIT_COMMITTER_EMAIL: 'media-lab@example.invalid',
    },
  });
}

function write(relative: string, contents: string): void {
  const file = path.join(repoRoot, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents, 'utf8');
}

function read(relative: string): string {
  return readFileSync(path.join(repoRoot, relative), 'utf8');
}

/** The study directory, relative to the repository root — how git names it. */
const STUDY_REL = 'media-lab/study';

/**
 * Every path under `root`, recursively, `.git/` aside — the breadth the
 * "writes no state file of its own" tests need to earn their name.
 *
 * They used to compare `readdirSync` at the **top level** of `repoRoot` and
 * `studyDir` only, plus a clean `git status`. A helper that dropped a
 * `.media-lab-state.json` under `out/`, or a gitignored dotfile anywhere, passed
 * all three: the top-level listing never saw it and `git status` ignores what
 * `.gitignore` covers. Decisions.md §10's rule — "the moment a helper needs its
 * own state file, it has become the thing this plan deleted" — is about the
 * whole tree, so the check is too. `.git/` is excluded because git's own
 * bookkeeping churns on every commit and is not the helper's state.
 */
function treeOf(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry !== '.git' && !entry.startsWith(`.git${path.sep}`))
    .sort();
}

/** Creates the study tree and commits it, so a helper has a repo to work in. */
function seedStudy(): void {
  write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 1 }\n');
  write(`${STUDY_REL}/in/S1/face.txt`, 'original face\n');
  write(`${STUDY_REL}/out/objects/keep-me.png`, 'object bytes\n');
  git(['add', '-A']);
  git(['commit', '-m', 'chore(media-lab): base', '-m', 'Verdict: keep']);
}

beforeEach(() => {
  repoRoot = mkdtempSync(path.join(tmpdir(), 'media-lab-git-'));
  studyDir = path.join(repoRoot, STUDY_REL);
  io = { out: [], err: [] };
  git(['init', '-b', 'main']);
  // Per-repo identity only — contract-external state (a global git config) is
  // never touched by this suite.
  git(['config', 'user.name', 'Media Lab Test']);
  git(['config', 'user.email', 'media-lab@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  // From git 2.54 a commit starts a detached `git maintenance run --auto` whose geometric repack writes packs into
  // `.git/objects` after the commit has returned, so `afterEach` deleting the repository races it and fails with
  // ENOTEMPTY. Off in this repository, the only one any test or helper commits in.
  git(['config', 'maintenance.auto', 'false']);
});

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

/** One manifest record in contract §6's shape, with only what these tests read set. */
function manifestRecord(overrides: Partial<ManifestRecord> & { runId: string }): ManifestRecord {
  return {
    v: 2,
    tool: 'media-lab@test',
    gitSha: 'unknown',
    requestKey: 'a'.repeat(64),
    endpoint: 'openai/gpt-image-2/edit',
    armId: 'arm',
    subjectId: 'S1',
    replicate: 0,
    prompt: 'a prompt',
    params: {},
    referenceHashes: [],
    seed: null,
    file: `out/objects/${'a'.repeat(64)}.png`,
    billableUnits: 1,
    costUsd: 0.09,
    ms: 10,
    attempts: 1,
    refusalExhausted: false,
    accepted: true,
    error: null,
    outcome: 'ok',
    at: '2026-08-16T10:00:00.000Z',
    ...overrides,
  };
}

/** Writes `<studyDir>/out/<runId>/manifest.jsonl`. */
function writeManifest(runId: string, records: readonly ManifestRecord[]): void {
  const dir = path.join(studyDir, 'out', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'manifest.jsonl'),
    `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
    'utf8',
  );
}

/** A runId in contract §3's shape, distinct per index. */
function runId(index: number): string {
  return `2026081${String(index % 10)}-14223${String(index % 10)}-a91f${String(index).padStart(2, '0')}`;
}

/** The trailer values git itself parses out of HEAD — never a re-read of our argv. */
function headTrailers(key: string): string[] {
  const raw = git(['log', '-1', `--format=%(trailers:key=${key},valueonly)`]).trim();

  return raw === '' ? [] : raw.split('\n');
}

/** The same answer through `git interpret-trailers --parse`, the other parser §11 names. */
function headTrailersViaInterpret(): string[] {
  const message = git(['log', '-1', '--format=%B']);
  const parsed = execFileSync('git', ['interpret-trailers', '--parse'], {
    cwd: repoRoot,
    input: message,
    encoding: 'utf8',
  });

  return parsed.trim() === '' ? [] : parsed.trim().split('\n');
}

// ---------------------------------------------------------------------------
// 5.1 — sanitisation (contract §11, the commitlint rules `nightale` enforces)
// ---------------------------------------------------------------------------

describe('sanitiseWhy', () => {
  it('keeps a well-formed why as the subject with no body', () => {
    expect(sanitiseWhy('warm palette, 3 plates')).toEqual({
      subject: 'warm palette, 3 plates',
      bodyLines: [],
    });
  });

  it('strips a trailing period (subject-full-stop: never)', () => {
    expect(sanitiseWhy('rim light washes the face.').subject).toBe('rim light washes the face');
  });

  it('rejects an empty why (subject-empty)', () => {
    expect(() => sanitiseWhy('')).toThrow(UsageError);
    expect(() => sanitiseWhy('   \n  ')).toThrow(UsageError);
  });

  it('rejects a why that is only a period, so stripping cannot leave it empty', () => {
    expect(() => sanitiseWhy('.')).toThrow(UsageError);
  });

  /**
   * **The letterless input is what reaches the guard this test names.**
   * `'WARM PALETTE'` is refused by `isPascalOrTitleCase` too, so deleting the
   * upper-case branch left every test in this file green — the throw simply
   * arrived from the next branch down, wearing the same `UsageError`. `'123'`
   * carries no letter, so `isPascalOrTitleCase` returns false by its own
   * `words.length === 0` clause and only the upper-case branch
   * (`value === value.toUpperCase()`, commitlint's own test) can refuse it. The
   * message is asserted for the same reason: the type alone cannot say which
   * rule fired.
   */
  it('rejects an all-caps why (subject-case bans upper-case)', () => {
    expect(() => sanitiseWhy('WARM PALETTE')).toThrow(UsageError);
    expect(() => sanitiseWhy('123')).toThrow(UsageError);
    expect(() => sanitiseWhy('123')).toThrow(/upper-case/u);
  });

  it('rejects a Pascal-Case why (subject-case bans pascal-case)', () => {
    expect(() => sanitiseWhy('WarmPalette3Plates')).toThrow(UsageError);
    // Contract §11 names this exact string as one that aborts.
    expect(() => sanitiseWhy('Warm Palette, 3 Plates')).toThrow(UsageError);
  });

  it('accepts a why whose later words are capitalised, which commitlint accepts', () => {
    expect(sanitiseWhy('tried OpenAI arm again').subject).toBe('tried OpenAI arm again');
  });

  it('carries exit 2 on a sanitisation failure', () => {
    let caught: unknown;
    try {
      sanitiseWhy('WARM PALETTE');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UsageError);
    expect((caught as UsageError).exitCode).toBe(2);
  });

  it('truncates the header to 100 characters and wraps the remainder into the body at 150', () => {
    const why = `${'wide gamut plate rework '.repeat(20)}end`;
    const { subject, bodyLines } = sanitiseWhy(why);

    expect(subject.length).toBeLessThanOrEqual(SUBJECT_MAX_LENGTH);
    expect((COMMIT_PREFIX + subject).length).toBeLessThanOrEqual(HEADER_MAX_LENGTH);
    expect(bodyLines.length).toBeGreaterThan(0);
    for (const line of bodyLines) expect(line.length).toBeLessThanOrEqual(BODY_MAX_LINE_LENGTH);
    // Nothing the operator typed is lost — the overflow moved, it did not vanish.
    expect(`${subject} ${bodyLines.join(' ')}`.replace(/\s+/g, ' ')).toBe(why.replace(/\s+/g, ' '));
  });

  it('does not leave the truncated subject ending in a period', () => {
    const why = `${'a'.repeat(80)}. and then a great deal more prose that must move into the body`;
    expect(sanitiseWhy(why).subject.endsWith('.')).toBe(false);
  });

  it('folds newlines out of the subject so the header stays one line', () => {
    expect(sanitiseWhy('warm palette\nand plates').subject).toBe('warm palette and plates');
  });
});

// ---------------------------------------------------------------------------
// 5.1 — keep
// ---------------------------------------------------------------------------

describe('keep', () => {
  it('writes a conventional subject and a Verdict trailer, and prints the git commands it ran', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');

    keep({ studyDir, why: 'warm palette, 3 plates', io: makeIo() });

    expect(git(['log', '-1', '--format=%s']).trim()).toBe('chore(media-lab): warm palette, 3 plates');
    expect(headTrailers('Verdict')).toEqual(['keep']);
    expect(io.out.join('\n')).toContain(`git add -A -- ${STUDY_REL}`);
    expect(io.out.join('\n')).toContain('git commit');
  });

  /**
   * **The third run is what gives this test its name.** With only the two runs
   * that carry HEAD, "one trailer per run recorded against the pre-commit HEAD"
   * and "one trailer per run in the study" have identical answers — deleting the
   * `gitSha` filter in `trailerRuns` left this green while its differently-named
   * siblings went red, so the property plan.md names here ("**exactly** the
   * runIds whose manifest `gitSha` equals HEAD before the commit") was pinned by
   * those siblings and not by this test. Run 3 records a sha this repository
   * never had, so the two readings now disagree and only the contract's passes.
   */
  it('writes one Run trailer per run whose manifest records the pre-commit HEAD', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [manifestRecord({ runId: runId(1), gitSha: head })]);
    writeManifest(runId(2), [manifestRecord({ runId: runId(2), gitSha: head })]);
    writeManifest(runId(3), [manifestRecord({ runId: runId(3), gitSha: 'b'.repeat(40) })]);

    keep({ studyDir, why: 'two runs against HEAD and one against something else', io: makeIo() });

    expect(headTrailers('Run')).toEqual([runId(1), runId(2)]);
    expect(headTrailers('Run')).not.toContain(runId(3));
  });

  it('excludes a run recorded against an earlier reachable commit, silently', () => {
    seedStudy();
    const older = git(['rev-parse', 'HEAD']).trim();
    write(`${STUDY_REL}/in/S1/face.txt`, 'second face\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore(media-lab): second', '-m', 'Verdict: keep']);
    const head = git(['rev-parse', 'HEAD']).trim();

    writeManifest(runId(1), [manifestRecord({ runId: runId(1), gitSha: head })]);
    writeManifest(runId(2), [manifestRecord({ runId: runId(2), gitSha: older })]);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 3 }\n');

    keep({ studyDir, why: 'only the current run', io: makeIo() });

    expect(headTrailers('Run')).toEqual([runId(1)]);
    expect(io.err.join('\n')).not.toContain(runId(2));
  });

  it('warns rather than dropping a run whose gitSha matches no reachable commit', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [manifestRecord({ runId: runId(1), gitSha: head })]);
    writeManifest(runId(3), [manifestRecord({ runId: runId(3), gitSha: 'unknown' })]);

    keep({ studyDir, why: 'one anomalous run', io: makeIo() });

    expect(headTrailers('Run')).toEqual([runId(1)]);
    const warnings = io.err.join('\n');
    expect(warnings).toContain(runId(3));
    expect(warnings).toContain('unknown');
  });

  it('puts twenty Run trailers in one paragraph, each under body-max-line-length', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    const ids = Array.from({ length: 20 }, (_unused, index) => `20260816-1422${String(index).padStart(2, '0')}-a91f3c`);
    for (const id of ids) writeManifest(id, [manifestRecord({ runId: id, gitSha: head })]);

    keep({ studyDir, why: 'twenty runs', io: makeIo() });

    // A repeated `-m` puts each trailer in its own paragraph, and git parses
    // only the last one — this would then return exactly one runId.
    expect(headTrailers('Run')).toEqual(ids);
    expect(headTrailersViaInterpret()).toEqual(['Verdict: keep', ...ids.map((id) => `Run: ${id}`)]);
    for (const line of git(['log', '-1', '--format=%B']).split('\n')) {
      expect(line.length).toBeLessThanOrEqual(BODY_MAX_LINE_LENGTH);
    }
  });

  it('keeps every Run trailer parseable when a long why overflows into a body paragraph', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [manifestRecord({ runId: runId(1), gitSha: head })]);
    writeManifest(runId(2), [manifestRecord({ runId: runId(2), gitSha: head })]);

    keep({ studyDir, why: `${'wide gamut plate rework '.repeat(12)}end`, io: makeIo() });

    // The overflow body must be emitted BEFORE the trailer block: git parses
    // only the final paragraph, so a body after the trailers empties this.
    expect(headTrailers('Run')).toEqual([runId(1), runId(2)]);
    expect(headTrailers('Verdict')).toEqual(['keep']);
    const message = git(['log', '-1', '--format=%B']);
    expect(message.indexOf('wide gamut')).toBeLessThan(message.indexOf('Verdict: keep'));
  });

  it('does not sweep a file staged outside the study directory into the commit', () => {
    seedStudy();
    write('src/unrelated.ts', 'export const x = 1\n');
    git(['add', 'src/unrelated.ts']);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 5 }\n');

    keep({ studyDir, why: 'scoped commit', io: makeIo() });

    const committed = git(['show', '--name-only', '--format=', 'HEAD']).trim().split('\n');
    expect(committed).toContain(`${STUDY_REL}/run.config.ts`);
    expect(committed).not.toContain('src/unrelated.ts');
    // Still staged, untouched by the helper.
    expect(git(['status', '--porcelain'])).toContain('A  src/unrelated.ts');
  });

  /**
   * **The last assertion is the one about git rather than about our printing.**
   * Deleting `-- <studyRel>` from the real `git add` left 46 of the 48 tests in
   * this file green, and both reds were assertions on the *printed* command —
   * the string, not the staging. `git status --porcelain` still reporting `??`
   * for the sibling is the effect itself: an unscoped `git add -A` stages it
   * (`A `), and a warning that says "will NOT be committed" is only true if
   * nothing outside the study was staged in the first place.
   */
  it('warns about changes elsewhere in the repository and proceeds', () => {
    seedStudy();
    write('src/unrelated.ts', 'export const x = 1\n');
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 6 }\n');

    keep({ studyDir, why: 'unrelated churn', io: makeIo() });

    expect(io.err.join('\n')).toContain('src/unrelated.ts');
    expect(git(['log', '-1', '--format=%s']).trim()).toBe('chore(media-lab): unrelated churn');
    // `--untracked-files=all`: the default collapses the untracked directory to
    // `?? src/`, which names no file and would pass against a staged one.
    expect(git(['status', '--porcelain', '--untracked-files=all'])).toContain(
      '?? src/unrelated.ts',
    );
  });

  it('rejects a why commitlint would abort on before anything is staged', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 7 }\n');
    const headBefore = git(['rev-parse', 'HEAD']).trim();

    expect(() => keep({ studyDir, why: 'WARM PALETTE', io: makeIo() })).toThrow(UsageError);

    // Nothing staged: the index still matches HEAD.
    expect(git(['diff', '--cached', '--name-only']).trim()).toBe('');
    expect(git(['rev-parse', 'HEAD']).trim()).toBe(headBefore);
    expect(io.out).toEqual([]);
  });

  /**
   * **`E_NO_REPO`, exit 3** — §1's thirteenth code, ruled in on 2026-08-16.
   *
   * This test previously asserted `isMediaLabError(caught) === false`: §1's
   * table carried no row for §11's refusal, so the helper threw a plain `Error`
   * that `cli.ts` mapped to exit 1 under §1's residual clause. The gap was
   * reported rather than closed by inventing a code, §1 grew the row, and the
   * expectation is inverted here rather than loosened — a refusal that is
   * "some error" is not the assertion, the named code and the *refused to
   * start* status are.
   */
  it('refuses outside a git repository with E_NO_REPO, exit 3, and an actionable message', () => {
    const loose = mkdtempSync(path.join(tmpdir(), 'media-lab-nogit-'));
    try {
      let caught: unknown;
      try {
        keep({ studyDir: loose, why: 'no repo here', io: makeIo() });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(UsageError);
      expect(isMediaLabError(caught)).toBe(true);
      expect((caught as { code: string }).code).toBe('E_NO_REPO');
      // Exit 3, not 1: nothing was staged, committed or restored, so this is a
      // precondition that failed — §1's "refused to start".
      expect((caught as { exitCode: number }).exitCode).toBe(3);
      // The exact refusal, not merely a message mentioning git: the sibling
      // guard ("is not inside THE git repository at …") carries the same two
      // words, so a loose match passes even with this refusal deleted.
      expect((caught as Error).message).toContain('is not inside a git repository');
      expect((caught as Error).message).toContain(realpathSync(loose));
    } finally {
      rmSync(loose, { recursive: true, force: true });
    }
  });

  it('writes no state file of its own', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 8 }\n');
    // The whole tree, not its top level — see `treeOf`.
    const before = treeOf(repoRoot);

    keep({ studyDir, why: 'no state', io: makeIo() });

    expect(treeOf(repoRoot)).toEqual(before);
    expect(git(['status', '--porcelain']).trim()).toBe('');
  });

  it('shells out through the injected runner rather than reaching for git itself', () => {
    const calls: string[][] = [];
    const runner: GitRunner = {
      run(args) {
        calls.push([...args]);
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
          return { status: 0, stdout: `${repoRoot}\n`, stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
    };
    seedStudy();

    keep({ studyDir, why: 'through the seam', io: makeIo(), git: runner });

    expect(calls.some((call) => call[0] === 'add')).toBe(true);
    expect(calls.some((call) => call[0] === 'commit')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5.2 — drop
// ---------------------------------------------------------------------------

describe('drop', () => {
  it('commits before it restores, so the rejected experiment stays in git log', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');

    drop({ studyDir, why: 'rim light washes the face', io: makeIo() });

    // The commit carries the REJECTED config, and the working tree carries the
    // restored one — which is only possible if the commit preceded the restore.
    expect(git(['show', `HEAD:${STUDY_REL}/run.config.ts`])).toContain('replicates: 9');
    expect(read(`${STUDY_REL}/run.config.ts`)).toContain('replicates: 1');
    expect(git(['log', '-1', '--format=%s']).trim()).toBe('chore(media-lab): rim light washes the face');
    expect(headTrailers('Verdict')).toEqual(['drop']);
  });

  it('restores run.config.ts and in/ and leaves out/ untouched', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');
    write(`${STUDY_REL}/in/S1/face.txt`, 'rejected face\n');
    write(`${STUDY_REL}/out/objects/keep-me.png`, 'rejected object bytes\n');

    drop({ studyDir, why: 'rejected crop', io: makeIo() });

    expect(read(`${STUDY_REL}/run.config.ts`)).toContain('replicates: 1');
    expect(read(`${STUDY_REL}/in/S1/face.txt`)).toBe('original face\n');
    // out/ is the record of what was tried, and drop never restores it.
    expect(read(`${STUDY_REL}/out/objects/keep-me.png`)).toBe('rejected object bytes\n');
  });

  it('leaves the restore unstaged, so the reverted config is visible in git diff', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');

    drop({ studyDir, why: 'dirty by design', io: makeIo() });

    expect(git(['diff', '--name-only']).trim()).toBe(`${STUDY_REL}/run.config.ts`);
  });

  it('restores the paths path-scoped, never the repository root', () => {
    seedStudy();
    write('src/unrelated.ts', 'v1\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore: unrelated']);
    write('src/unrelated.ts', 'v2\n');
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');

    drop({ studyDir, why: 'scoped restore', io: makeIo() });

    // The last keep predates `src/unrelated.ts`'s v2, and a `-- .` restore
    // would take it back to v1.
    expect(read('src/unrelated.ts')).toBe('v2\n');
    expect(io.out.join('\n')).toContain(`${STUDY_REL}/run.config.ts`);
  });

  it('skips the restore with a printed reason when there is no prior keep', () => {
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 1 }\n');
    write(`${STUDY_REL}/in/S1/face.txt`, 'original face\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore: initial import']);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');

    drop({ studyDir, why: 'no prior keep', io: makeIo() });

    expect(git(['log', '-1', '--format=%s']).trim()).toBe('chore(media-lab): no prior keep');
    // The commit happened; only the restore was skipped, and it said why.
    expect(read(`${STUDY_REL}/run.config.ts`)).toContain('replicates: 9');
    // **Branch-specific, as its sibling below is with `/predates/i`.** The
    // assertion here used to be `/no .*keep/i`, which the *other* skip message
    // also satisfies — "**no**te: the last **keep** … predates the study" — so
    // the two branches were interchangeable under it and either could have
    // taken the other's path undetected.
    expect(io.err.join('\n')).toMatch(/no prior commit carries/i);
    expect(io.err.join('\n')).not.toMatch(/predates/i);
  });

  it('skips the restore with a printed reason when the last keep predates the study', () => {
    write('src/unrelated.ts', 'v1\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore(media-lab): before the study', '-m', 'Verdict: keep']);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');
    write(`${STUDY_REL}/in/S1/face.txt`, 'first face\n');

    drop({ studyDir, why: 'keep predates the study', io: makeIo() });

    expect(git(['log', '-1', '--format=%s']).trim()).toBe('chore(media-lab): keep predates the study');
    expect(read(`${STUDY_REL}/run.config.ts`)).toContain('replicates: 9');
    expect(io.err.join('\n')).toMatch(/predates/i);
  });

  it('resolves the last keep as the most recent Verdict: keep, not the most recent commit', () => {
    seedStudy();
    const target = git(['rev-parse', 'HEAD']).trim();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore(media-lab): a dropped step', '-m', 'Verdict: drop']);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');

    drop({ studyDir, why: 'back to the last keep', io: makeIo() });

    expect(read(`${STUDY_REL}/run.config.ts`)).toContain('replicates: 1');
    expect(io.out.join('\n')).toContain(target);
  });

  it('rejects a why commitlint would abort on before anything is staged', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');

    expect(() => drop({ studyDir, why: 'wrecked it.', io: makeIo() })).not.toThrow();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 10 }\n');
    expect(() => drop({ studyDir, why: 'WRECKED IT', io: makeIo() })).toThrow(UsageError);
    expect(git(['diff', '--cached', '--name-only']).trim()).toBe('');
  });

  it('writes no state file of its own', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 9 }\n');
    // `drop` restores, so the *contents* of run.config.ts change — the set of
    // paths must not. Taken over the whole repository, so a state file dropped
    // outside the study, or under out/, or as a gitignored dotfile, is caught.
    const before = treeOf(repoRoot);

    drop({ studyDir, why: 'no state', io: makeIo() });

    expect(treeOf(repoRoot)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// 5.3 — log
// ---------------------------------------------------------------------------

describe('log', () => {
  it('joins commits to their runs on the Run trailers, with attempts and cost', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [
      manifestRecord({ runId: runId(1), gitSha: head, costUsd: 0.2, attempts: 1 }),
      manifestRecord({
        runId: runId(1),
        gitSha: head,
        requestKey: 'b'.repeat(64),
        costUsd: 0.16,
        attempts: 2,
      }),
    ]);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');
    keep({ studyDir, why: 'warm palette, 3 plates', io: makeIo() });

    io = { out: [], err: [] };
    log({ studyDir, io: makeIo() });

    const line = io.out.find((entry) => entry.includes('warm palette'));
    expect(line).toBeDefined();
    expect(line).toContain('Verdict: keep');
    expect(line).toContain('1 run');
    expect(line).toContain('3 attempts');
    expect(line).toContain('$0.36');
  });

  /**
   * §6: "`billableUnits: null` is a supported state… `log` prints a blank cost
   * column rather than a zero". A zero here is not a cosmetic difference — it is
   * the money surface of the one command a maintainer reads before deciding the
   * next experiment, telling them a billed run was free.
   *
   * The row is `ok` with `accepted: true` and `costUsd: null`, which is §6's
   * definition of an unknown cost exactly: billed, amount unreported. A `cached`
   * row would be the *other* null and must still print `$0.00`.
   */
  it('prints a blank cost column for a run that was billed but carries no amount', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [
      manifestRecord({
        runId: runId(1),
        gitSha: head,
        outcome: 'ok',
        accepted: true,
        billableUnits: null,
        costUsd: null,
      }),
    ]);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');
    keep({ studyDir, why: 'a billed run with no reported amount', io: makeIo() });

    io = { out: [], err: [] };
    log({ studyDir, io: makeIo() });

    const line = io.out.find((entry) => entry.includes('a billed run with no reported amount'));
    expect(line).toBeDefined();
    expect(line).toContain('$ —');
    // The failure this guards: a zero that reads as "this run was free".
    expect(line).not.toContain('$0.00');
  });

  /**
   * The other half of §6's rule, and the half a blank column cannot express: a
   * run that is **partly** priced prints what is known plus a marker for what is
   * not. Dropping the `+?` suffix understates a real bill silently, and reads as
   * a complete total rather than a floor.
   */
  it('marks a partly priced run with +?, so the printed total reads as a floor', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [
      manifestRecord({ runId: runId(1), gitSha: head, costUsd: 0.2 }),
      manifestRecord({
        runId: runId(1),
        gitSha: head,
        requestKey: 'e'.repeat(64),
        outcome: 'ok',
        accepted: true,
        billableUnits: null,
        costUsd: null,
      }),
    ]);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');
    keep({ studyDir, why: 'one priced row and one unpriced', io: makeIo() });

    io = { out: [], err: [] };
    log({ studyDir, io: makeIo() });

    const line = io.out.find((entry) => entry.includes('one priced row and one unpriced'));
    expect(line).toBeDefined();
    expect(line).toContain('$0.20+?');
  });

  it('prints a commit with no Run trailer without run data rather than failing', () => {
    seedStudy();

    log({ studyDir, io: makeIo() });

    const line = io.out.find((entry) => entry.includes('base'));
    expect(line).toBeDefined();
    // **What the name implies: no run data at all.** `not.toContain('runs')`
    // passed on a row reading `1 run` — the singular — so a commit that had
    // wrongly joined to exactly one run satisfied the assertion that it had
    // joined to none. Each field the join adds is now excluded by name.
    expect(line).not.toMatch(/\b\d+ runs?\b/u);
    expect(line).not.toMatch(/attempts/u);
    expect(line).not.toMatch(/\$/u);
    expect(line).not.toMatch(/failed/u);
    expect(io.err.join('\n')).not.toMatch(/error/i);
  });

  it('reads run data through the fold, so a superseded failure does not replace an ok', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    const key = 'c'.repeat(64);
    writeManifest(runId(1), [
      manifestRecord({ runId: runId(1), gitSha: head, requestKey: key, outcome: 'ok', attempts: 1 }),
      manifestRecord({
        runId: runId(1),
        gitSha: head,
        requestKey: key,
        outcome: 'error',
        error: 'boom',
        costUsd: null,
        accepted: false,
        attempts: 2,
      }),
    ]);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');
    keep({ studyDir, why: 'a retry that succeeded first', io: makeIo() });

    io = { out: [], err: [] };
    log({ studyDir, io: makeIo() });

    const line = io.out.find((entry) => entry.includes('a retry that succeeded first'));
    expect(line).toBeDefined();
    expect(line).not.toContain('failed');
  });

  it('counts a refusalExhausted skip row as a failure, since outcome is the predicate', () => {
    seedStudy();
    const head = git(['rev-parse', 'HEAD']).trim();
    writeManifest(runId(1), [
      // §6's skip row: a genuine failure carrying `error: null`. A helper using
      // `error !== null` as its failure predicate reports this run as fine.
      manifestRecord({
        runId: runId(1),
        gitSha: head,
        requestKey: 'd'.repeat(64),
        outcome: 'refused',
        refusalExhausted: true,
        attempts: 0,
        accepted: false,
        billableUnits: null,
        costUsd: null,
        error: null,
        ms: 0,
      }),
    ]);
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 2 }\n');
    keep({ studyDir, why: 'a permanently refusing cell', io: makeIo() });

    io = { out: [], err: [] };
    log({ studyDir, io: makeIo() });

    const line = io.out.find((entry) => entry.includes('a permanently refusing cell'));
    expect(line).toBeDefined();
    expect(line).toContain('1 failed');
  });

  it('prints the git command it ran and writes no state file of its own', () => {
    seedStudy();
    const before = treeOf(repoRoot);

    log({ studyDir, io: makeIo() });

    expect(io.out.join('\n')).toContain('git log');
    expect(treeOf(repoRoot)).toEqual(before);
    expect(git(['status', '--porcelain']).trim()).toBe('');
  });

  /**
   * §1 scopes `E_NO_REPO` to `keep`, `drop` **and `log`**, so the code is
   * asserted here too rather than only on the committing helpers. A bare
   * `toThrow(/is not inside a git repository/)` passes just as well against the
   * plain `Error` this used to be — it names the message, not the contract — so
   * the code and the status are pinned alongside it.
   */
  it('refuses outside a git repository with E_NO_REPO and exit 3', () => {
    const loose = mkdtempSync(path.join(tmpdir(), 'media-lab-nogit-'));
    try {
      let caught: unknown;
      try {
        log({ studyDir: loose, io: makeIo() });
      } catch (error) {
        caught = error;
      }

      expect((caught as Error).message).toMatch(/is not inside a git repository/u);
      expect(isMediaLabError(caught)).toBe(true);
      expect((caught as { code: string }).code).toBe('E_NO_REPO');
      expect((caught as { exitCode: number }).exitCode).toBe(3);
    } finally {
      rmSync(loose, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 5.5 — the git-lfs assert (the helper; cli.ts wiring is step 5.5's own scope)
// ---------------------------------------------------------------------------

describe('assertGitLfs', () => {
  it('throws E_NO_LFS with exit 3 when git lfs is absent', () => {
    const runner: GitRunner = {
      run: () => ({ status: 1, stdout: '', stderr: "git: 'lfs' is not a git command" }),
    };

    let caught: unknown;
    try {
      assertGitLfs({ git: runner });
    } catch (error) {
      caught = error;
    }

    expect(isMediaLabError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('E_NO_LFS');
    expect((caught as { exitCode: number }).exitCode).toBe(3);
  });

  it('passes when git lfs answers', () => {
    const runner: GitRunner = {
      run: () => ({ status: 0, stdout: 'git-lfs/3.5.1\n', stderr: '' }),
    };

    expect(() => {
      assertGitLfs({ git: runner });
    }).not.toThrow();
  });

  it('asks git for its lfs version rather than probing the filesystem', () => {
    const calls: string[][] = [];
    assertGitLfs({
      git: {
        run(args) {
          calls.push([...args]);
          return { status: 0, stdout: 'git-lfs/3.5.1\n', stderr: '' };
        },
      },
    });

    expect(calls).toEqual([['lfs', 'version']]);
  });
});

// ---------------------------------------------------------------------------
// Pathspecs are literal, never globs (the reach `drop` must not have)
// ---------------------------------------------------------------------------

/**
 * **Every pathspec these helpers pass is a literal path.**
 *
 * git reads a pathspec containing `*`, `?` or `[` as a glob, and four sites pass
 * an interpolated `<studyRel>`: the add, the commit, `ls-tree` and `drop`'s
 * restore. A study named `study[1]` therefore made
 * `<studyRel>/run.config.ts` a *pattern* that a sibling `study1/` matches — so
 * `drop`, the one command in this tool that discards work, reverted the sibling
 * and destroyed an uncommitted edit in it. `warnAboutChangesElsewhere` stayed
 * silent throughout, because its filter is a literal `startsWith` and it was
 * therefore comparing by different rules than the command it warns about.
 *
 * `GIT_LITERAL_PATHSPECS=1` in `createGitRunner`'s environment closes all four
 * at once, and a fifth site added later cannot opt out of it.
 */
describe('literal pathspecs', () => {
  /** A study whose directory name is a glob, and a sibling the glob matches. */
  const GLOB_STUDY = 'lab/study[1]';
  const SIBLING = 'lab/study1';

  function seedGlobStudy(): string {
    write(`${GLOB_STUDY}/run.config.ts`, 'export default { replicates: 1 }\n');
    write(`${GLOB_STUDY}/in/S1/face.txt`, 'original face\n');
    write(`${GLOB_STUDY}/out/objects/keep-me.png`, 'object bytes\n');
    write(`${SIBLING}/run.config.ts`, 'the sibling, committed\n');
    write(`${SIBLING}/in/S1/face.txt`, 'the sibling face, committed\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore(media-lab): base', '-m', 'Verdict: keep']);

    return path.join(repoRoot, GLOB_STUDY);
  }

  it('does not let drop’s restore reach a sibling the study name globs onto', () => {
    const globStudy = seedGlobStudy();
    // The edit that must survive: uncommitted work in a *different* directory,
    // which the glob form of the study's own pathspec matches.
    write(`${SIBLING}/run.config.ts`, 'the sibling, EDITED and not committed\n');
    write(`${SIBLING}/in/S1/face.txt`, 'the sibling face, EDITED and not committed\n');
    write(`${GLOB_STUDY}/run.config.ts`, 'export default { replicates: 9 }\n');

    drop({ studyDir: globStudy, why: 'a study whose name is a glob', io: makeIo() });

    // The sibling's uncommitted work is untouched. This is the assertion: under
    // glob pathspecs both lines came back as the committed text.
    expect(read(`${SIBLING}/run.config.ts`)).toContain('EDITED and not committed');
    expect(read(`${SIBLING}/in/S1/face.txt`)).toContain('EDITED and not committed');
    // And the study itself was still restored, so the fix did not simply make
    // the restore a no-op.
    expect(read(`${GLOB_STUDY}/run.config.ts`)).toContain('replicates: 1');
  });

  /**
   * **The runner itself, not one helper's use of it.**
   *
   * Measured while writing these tests: of the four interpolated sites, only
   * `git restore` demonstrably globs onto the sibling — `add`, `commit` and
   * `ls-tree` did not match `lab/study1/...` from a `lab/study[1]` pathspec in
   * this repository. A test asserting the sibling survives `keep` would
   * therefore be a **check that cannot fail**, passing with the fix reverted, so
   * it is not written. What is written instead is the property the fix actually
   * establishes — the runner spawns git with globbing off — proved on
   * `ls-files`, which does glob, and which the helpers do not use. That keeps
   * the guard honest about scope: the env covers every site, the reach was
   * demonstrated on one, and a future site that globs is covered without a new
   * test.
   */
  it('spawns git with pathspec globbing off, at the runner', () => {
    seedGlobStudy();
    const runner = createGitRunner();

    const globbed = runner.run(['ls-files', '--', `${GLOB_STUDY}/run.config.ts`], {
      cwd: repoRoot,
    });

    // Under globbing this returns the **sibling's** file, which is the whole
    // mechanism by which `drop` reached outside the study.
    expect(globbed.status).toBe(0);
    expect(globbed.stdout.trim()).toBe(`${GLOB_STUDY}/run.config.ts`);
    expect(globbed.stdout).not.toContain(`${SIBLING}/run.config.ts`);
  });

  it('prints the literal-pathspec assignment as part of the command it ran', () => {
    seedStudy();
    write(`${STUDY_REL}/run.config.ts`, 'export default { replicates: 3 }\n');

    keep({ studyDir, why: 'the printed command is the one that ran', io: makeIo() });

    // The binding rule is that the helper prints the command it **ran**. A line
    // omitting the assignment would be a command that behaves differently on
    // exactly the directories the variable protects.
    expect(io.out.join('\n')).toContain(`GIT_LITERAL_PATHSPECS=1 git add -A -- ${STUDY_REL}`);
    expect(io.out.join('\n')).toContain('GIT_LITERAL_PATHSPECS=1 git commit');
  });
});

// ---------------------------------------------------------------------------
// The changes-elsewhere warning compares the same bytes git printed
// ---------------------------------------------------------------------------

describe('warn-don’t-refuse, on a non-ASCII study path', () => {
  /**
   * Under the default `core.quotePath`, `git status --porcelain` C-quotes any
   * path with a non-ASCII byte: `media-lab/studié/in/a.png` comes back as
   * `"media-lab/stud\303\251/in/a.png"`. The filter strips the surrounding
   * quotes but does not unescape, so the study's **own** files failed the prefix
   * test and were reported to the operator as "changes elsewhere … will NOT be
   * committed" — about the very files being committed. `-c core.quotePath=false`
   * removes the class rather than adding an unescaper that must track git's.
   */
  const ACCENTED = 'media-lab/studié';

  it('does not report the study’s own files as changes elsewhere', () => {
    write(`${ACCENTED}/run.config.ts`, 'export default { replicates: 1 }\n');
    write(`${ACCENTED}/in/S1/façade.txt`, 'original\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore(media-lab): base', '-m', 'Verdict: keep']);
    write(`${ACCENTED}/run.config.ts`, 'export default { replicates: 5 }\n');
    write(`${ACCENTED}/in/S1/façade.txt`, 'edited\n');

    keep({ studyDir: path.join(repoRoot, ACCENTED), why: 'an accented study path', io: makeIo() });

    expect(io.err.join('\n')).not.toMatch(/change\(s\) outside/u);
    // The commit really did take those files, so the silence is correct rather
    // than the warning simply being unreachable.
    const committed = git(['show', '--name-only', '--format=', 'HEAD']).trim();
    expect(committed).toContain('run.config.ts');
  });

  it('still warns about a real change elsewhere, from an accented study', () => {
    write(`${ACCENTED}/run.config.ts`, 'export default { replicates: 1 }\n');
    git(['add', '-A']);
    git(['commit', '-m', 'chore(media-lab): base', '-m', 'Verdict: keep']);
    write(`${ACCENTED}/run.config.ts`, 'export default { replicates: 5 }\n');
    write('src/unrelated.ts', 'edited elsewhere\n');

    keep({ studyDir: path.join(repoRoot, ACCENTED), why: 'an accented study path', io: makeIo() });

    expect(io.err.join('\n')).toMatch(/change\(s\) outside/u);
    expect(io.err.join('\n')).toContain('src/unrelated.ts');
  });
});

// ---------------------------------------------------------------------------
// §11's three refusal conditions say three different, true things
// ---------------------------------------------------------------------------

describe('E_NO_REPO’s path messages', () => {
  it('tells a study at the repository root what is actually true of it', () => {
    seedStudy();
    let caught: unknown;
    try {
      keep({ studyDir: repoRoot, why: 'the study is the root', io: makeIo() });
    } catch (error) {
      caught = error;
    }

    expect(isMediaLabError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('E_NO_REPO');
    // The refusal stands — `git add -A -- ''` scopes nothing, so §11's scoping
    // would silently become repository-wide — but it no longer claims the root
    // "is not inside the git repository at <itself>".
    expect((caught as Error).message).toContain('is the root of the git repository');
    expect((caught as Error).message).not.toContain('is not inside the git repository');
  });

  it('tells a study outside the repository what is actually true of it', () => {
    seedStudy();
    const outside = mkdtempSync(path.join(tmpdir(), 'media-lab-outside-'));
    try {
      let caught: unknown;
      try {
        // `--show-toplevel` from the study resolves the *outside* directory's
        // own repo state, so this is driven through the seam to put a repoRoot
        // and a study on genuinely different trees.
        keep({
          studyDir: outside,
          why: 'the study is elsewhere',
          io: makeIo(),
          git: {
            run(args) {
              if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
                return { status: 0, stdout: `${repoRoot}\n`, stderr: '' };
              }
              return { status: 0, stdout: '', stderr: '' };
            },
          },
        });
      } catch (error) {
        caught = error;
      }

      expect(isMediaLabError(caught)).toBe(true);
      expect((caught as { code: string }).code).toBe('E_NO_REPO');
      expect((caught as Error).message).toContain('is not inside the git repository');
      expect((caught as Error).message).not.toContain('is the root of the git repository');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
