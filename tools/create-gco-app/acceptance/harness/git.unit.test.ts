import { describe, expect, it } from 'vitest';
import { lefthookNoOpExitAccepted, lefthookSkipVerdict } from './git.js';

// Lines copied from real `lefthook run <hook> --command <name> --verbose` output
// (gco-devkit#557): the skip line carries lefthook's `│` gutter, and 2.1.14
// (evilmartians/lefthook#1512) follows it with the "no job matching" error.
const SKIP_NO_FILES = '│  main-format (skip) no files for inspection';
const SKIP_NO_MATCH = '│  main-lint-tsc (skip) no matching staged files';
const ERR_1512 = (name: string, hook: string): string =>
  `Error: failed to run the hook: no job matching ${name} found in hook "${hook}"`;

function out(...lines: string[]): string {
  return ['│  [lefthook] git: git status --short --porcelain -z', ...lines, ''].join('\n');
}

describe('lefthookSkipVerdict', () => {
  it('reads a skip for "no files for inspection"', () => {
    expect(lefthookSkipVerdict(out(SKIP_NO_FILES), 'main-format').skipped).toBe(true);
  });

  it('reads a skip for "no matching staged files"', () => {
    expect(lefthookSkipVerdict(out(SKIP_NO_MATCH), 'main-lint-tsc').skipped).toBe(true);
  });

  it('reads a skip for "no matching push files" (a pre-push job)', () => {
    expect(
      lefthookSkipVerdict(out('│  api-quality (skip) no matching push files'), 'api-quality')
        .skipped,
    ).toBe(true);
  });

  it('reads a skip when the #1512 error for the same job and hook follows the skip line', () => {
    const verdict = lefthookSkipVerdict(
      out(SKIP_NO_FILES, ERR_1512('main-format', 'pre-commit')),
      'main-format',
    );
    expect(verdict.skipped).toBe(true);
    expect(verdict.reason).toBe('no files for inspection');
  });

  it('reads a skip through ANSI colour codes', () => {
    expect(
      lefthookSkipVerdict(
        out(`\u001b[38;2;56;56;56m│\u001b[0m  main-format (skip) no files for inspection`),
        'main-format',
      ).skipped,
    ).toBe(true);
  });

  it('does not read a skip from the #1512 error alone (a misspelt name prints only that)', () => {
    expect(
      lefthookSkipVerdict(out(ERR_1512('main-format', 'pre-commit')), 'main-format').skipped,
    ).toBe(false);
  });

  it('does not read a skip from a different job’s skip line', () => {
    expect(lefthookSkipVerdict(out(SKIP_NO_FILES), 'main-lint-code').skipped).toBe(false);
  });

  it('does not read a skip from a job whose name contains the name asked for', () => {
    expect(
      lefthookSkipVerdict(out('│  main-format-extra (skip) no files for inspection'), 'main-format')
        .skipped,
    ).toBe(false);
    expect(
      lefthookSkipVerdict(out('│  pre-main-format (skip) no files for inspection'), 'main-format')
        .skipped,
    ).toBe(false);
  });

  it('does not read a skip that is not the glob skip', () => {
    expect(lefthookSkipVerdict(out('│  main-format (skip) settings'), 'main-format').skipped).toBe(
      false,
    );
  });

  it('does not read a skip whose reason carries trailing text', () => {
    expect(
      lefthookSkipVerdict(out('│  main-format (skip) no files for inspection (x)'), 'main-format')
        .skipped,
    ).toBe(false);
  });

  it('does not read a skip when the job ran', () => {
    expect(
      lefthookSkipVerdict(
        out(
          '┃  api-quality ❯ ',
          'summary: (done in 14.23 seconds)',
          '✔️ api-quality (14.23 seconds)',
        ),
        'api-quality',
      ).skipped,
    ).toBe(false);
  });

  it('does not read a skip from empty output', () => {
    expect(lefthookSkipVerdict('', 'main-format').skipped).toBe(false);
  });
});

describe('lefthookNoOpExitAccepted', () => {
  const skipped = out(SKIP_NO_FILES);

  it('accepts exit 0', () => {
    expect(lefthookNoOpExitAccepted(0, skipped, 'main-format', 'pre-commit')).toBe(true);
  });

  it('accepts exit 1 carrying exactly the #1512 line for this job and hook', () => {
    expect(
      lefthookNoOpExitAccepted(
        1,
        out(SKIP_NO_FILES, ERR_1512('main-format', 'pre-commit')),
        'main-format',
        'pre-commit',
      ),
    ).toBe(true);
  });

  it('refuses exit 1 with no #1512 line', () => {
    expect(lefthookNoOpExitAccepted(1, skipped, 'main-format', 'pre-commit')).toBe(false);
  });

  it('refuses exit 1 whose #1512 line names another job', () => {
    expect(
      lefthookNoOpExitAccepted(
        1,
        out(SKIP_NO_FILES, ERR_1512('main-format-extra', 'pre-commit')),
        'main-format',
        'pre-commit',
      ),
    ).toBe(false);
  });

  it('refuses exit 1 whose #1512 line names another hook', () => {
    expect(
      lefthookNoOpExitAccepted(
        1,
        out(SKIP_NO_FILES, ERR_1512('main-format', 'pre-push')),
        'main-format',
        'pre-commit',
      ),
    ).toBe(false);
  });

  it('refuses exit 1 carrying a second error beside the #1512 line', () => {
    expect(
      lefthookNoOpExitAccepted(
        1,
        out(SKIP_NO_FILES, 'Error: could not load config', ERR_1512('main-format', 'pre-commit')),
        'main-format',
        'pre-commit',
      ),
    ).toBe(false);
  });

  it('refuses exit 1 carrying a second error AFTER the #1512 line', () => {
    expect(
      lefthookNoOpExitAccepted(
        1,
        out(SKIP_NO_FILES, ERR_1512('main-format', 'pre-commit'), 'Error: could not load config'),
        'main-format',
        'pre-commit',
      ),
    ).toBe(false);
  });

  it('refuses any other exit code, even with the #1512 line', () => {
    expect(
      lefthookNoOpExitAccepted(
        2,
        out(SKIP_NO_FILES, ERR_1512('main-format', 'pre-commit')),
        'main-format',
        'pre-commit',
      ),
    ).toBe(false);
  });
});
