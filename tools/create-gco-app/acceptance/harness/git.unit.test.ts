import { describe, expect, it } from 'vitest';
import { lefthookNoOpExitAccepted, lefthookSkipVerdict } from './git.js';

// Lines copied from real `lefthook run <hook> --command <name> --verbose` output
// (gco-devkit#557): the skip line carries lefthook's `│` gutter, and ≥2.1.14
// (evilmartians/lefthook#1512) follows it with the "no job matching" error;
// ≥2.3 prints that error alone.
const SKIP_NO_FILES = '│  main-format (skip) no files for inspection';
const SKIP_NO_MATCH = '│  main-lint-tsc (skip) no matching staged files';
const ERR_1512 = (name: string, hook: string): string =>
  `Error: failed to run the hook: no job matching ${name} found in hook "${hook}"`;

function out(...lines: string[]): string {
  return ['│  [lefthook] git: git status --short --porcelain -z', ...lines, ''].join('\n');
}

/** A NO-OP-SAFE verdict for a pre-commit job; exit 0 unless given. */
function verdict(output: string, name: string, exitCode = 0, hook = 'pre-commit') {
  return lefthookSkipVerdict(exitCode, output, name, hook);
}

describe('lefthookSkipVerdict', () => {
  it('reads a skip for "no files for inspection"', () => {
    expect(verdict(out(SKIP_NO_FILES), 'main-format').skipped).toBe(true);
  });

  it('reads a skip for "no matching staged files"', () => {
    expect(verdict(out(SKIP_NO_MATCH), 'main-lint-tsc').skipped).toBe(true);
  });

  it('reads a skip for "no matching push files" (a pre-push job)', () => {
    expect(
      verdict(out('│  api-quality (skip) no matching push files'), 'api-quality').skipped,
    ).toBe(true);
  });

  it('reads a skip when the #1512 error for the same job and hook follows the skip line', () => {
    const v = verdict(out(SKIP_NO_FILES, ERR_1512('main-format', 'pre-commit')), 'main-format', 1);
    expect(v.skipped).toBe(true);
    expect(v.reason).toBe('no files for inspection');
  });

  it('reads a skip through ANSI colour codes', () => {
    expect(
      verdict(
        out(`\u001b[38;2;56;56;56m│\u001b[0m  main-format (skip) no files for inspection`),
        'main-format',
      ).skipped,
    ).toBe(true);
  });

  it('reads a skip from exit 1 with the #1512 line alone (lefthook ≥2.3)', () => {
    const v = verdict(out(ERR_1512('main-format', 'pre-commit')), 'main-format', 1);
    expect(v.skipped).toBe(true);
    expect(v.reason).toBeNull();
  });

  it('does not read a skip from the #1512 line on exit 0', () => {
    expect(verdict(out(ERR_1512('main-format', 'pre-commit')), 'main-format').skipped).toBe(false);
  });

  it('does not read a skip from a #1512 line naming another job or hook', () => {
    expect(
      verdict(out(ERR_1512('main-format-extra', 'pre-commit')), 'main-format', 1).skipped,
    ).toBe(false);
    expect(verdict(out(ERR_1512('main-format', 'pre-push')), 'main-format', 1).skipped).toBe(false);
  });

  it('does not read a skip from a #1512 line beside another error', () => {
    expect(
      verdict(
        out('Error: could not load config', ERR_1512('main-format', 'pre-commit')),
        'main-format',
        1,
      ).skipped,
    ).toBe(false);
  });

  it('does not read a skip from a different job’s skip line', () => {
    expect(verdict(out(SKIP_NO_FILES), 'main-lint-code').skipped).toBe(false);
  });

  it('does not read a skip from a job whose name contains the name asked for', () => {
    expect(
      verdict(out('│  main-format-extra (skip) no files for inspection'), 'main-format').skipped,
    ).toBe(false);
    expect(
      verdict(out('│  pre-main-format (skip) no files for inspection'), 'main-format').skipped,
    ).toBe(false);
  });

  it('does not read a skip that is not the glob skip', () => {
    expect(verdict(out('│  main-format (skip) settings'), 'main-format').skipped).toBe(false);
  });

  it('does not read a skip whose reason carries trailing text', () => {
    expect(
      verdict(out('│  main-format (skip) no files for inspection (x)'), 'main-format').skipped,
    ).toBe(false);
  });

  it('does not read a skip when the job ran', () => {
    expect(
      verdict(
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
    expect(verdict('', 'main-format').skipped).toBe(false);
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
