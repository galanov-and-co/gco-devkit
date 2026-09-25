import { describe, expect, it } from 'vitest';
import type { CommandResult } from './exec.js';
import {
  countPlaywrightTests,
  countSvelteCheckFiles,
  commandFailureMessage,
  headAndTail,
  playwrightTestFailed,
} from './t3.js';

function result(output: string): CommandResult {
  return {
    exitCode: 0,
    stdout: '',
    stderr: output,
    output,
    timedOut: false,
    command: 'playwright test --reporter=json',
    cwd: '/tmp/project/e2e',
  };
}

describe('Playwright JSON no-op proofs', () => {
  it('counts the current mixed-stream reporter stats when stdout is empty', () => {
    expect(
      countPlaywrightTests(
        result(
          'Running 6 tests using 2 workers\n' +
            '{"corepack":"preparing pnpm"}\n' +
            '{"docker":"build progress"}\n' +
            JSON.stringify({
              config: { version: '1.57.0' },
              suites: [],
              errors: [],
              stats: { expected: 6, unexpected: 0 },
            }) +
            '\nFinished',
        ),
      ),
    ).toBe(6);
  });

  it('recognizes the named failed worker health test', () => {
    expect(
      playwrightTestFailed(
        result(
          '{"docker":"build progress"}\n' +
            JSON.stringify({
              config: { version: '1.57.0' },
              suites: [
                {
                  specs: [
                    {
                      title: 'worker health endpoint responds @smoke',
                      tests: [{ results: [{ status: 'failed' }] }],
                    },
                  ],
                },
              ],
              stats: { expected: 1, unexpected: 1 },
            }),
        ),
        'worker health endpoint responds @smoke',
      ),
    ).toBe(true);
  });

  it('rejects a suites-only JSON object from a non-Playwright producer', () => {
    expect(
      playwrightTestFailed(
        result(
          JSON.stringify({
            suites: [
              {
                specs: [
                  {
                    title: 'worker health endpoint responds @smoke',
                    tests: [{ results: [{ status: 'failed' }] }],
                  },
                ],
              },
            ],
          }),
        ),
        'worker health endpoint responds @smoke',
      ),
    ).toBe(false);
  });
});

describe('svelte-check denominator — both output shapes', () => {
  // svelte-check >=4.7.0 picks its output shape from `process.env.CLAUDECODE`,
  // so the SAME correct scaffold prints one shape in CI and the other under an
  // agent harness. A `lint:svelte` assertion that matched only the human prose
  // therefore failed a green scaffold. Both shapes are pinned here so the
  // denominator can never again depend on who ran the suite.
  it('reads the file count from the machine summary (agent harness shape)', () => {
    expect(
      countSvelteCheckFiles(
        result(
          '1785904547113 START "/tmp/project/frontend/main"\n' +
            '1785904547234 COMPLETED 2009 FILES 0 ERRORS 0 WARNINGS 0 FILES_WITH_PROBLEMS\n',
        ),
      ),
    ).toBe(2009);
  });

  it('reads the file count from the human summary (CI shape)', () => {
    expect(
      countSvelteCheckFiles(
        result(
          'Loading svelte-check in workspace: /tmp/project/frontend/main\n' +
            'Getting Svelte diagnostics...\n' +
            'svelte-check found 0 errors and 0 warnings in 2009 files\n',
        ),
      ),
    ).toBe(2009);
  });

  it('returns 0 when neither shape carries a count — the no-op signal', () => {
    expect(countSvelteCheckFiles(result('Loading svelte-check in workspace: /x\n'))).toBe(0);
  });
});

describe('headAndTail — a failure message keeps both ends of the output', () => {
  it('returns output within the limit unchanged', () => {
    expect(headAndTail('short output', 100)).toBe('short output');
  });

  it('keeps the head, where a webServer names why it exited, and the tail', () => {
    const output = `HEAD-MARKER ${'x'.repeat(10_000)} TAIL-MARKER`;
    const kept = headAndTail(output, 1000);
    expect(kept.startsWith('HEAD-MARKER')).toBe(true);
    expect(kept.endsWith('TAIL-MARKER')).toBe(true);
  });

  it('names how much it dropped, and keeps no more than the limit of output', () => {
    const output = 'a'.repeat(600) + 'b'.repeat(600);
    const kept = headAndTail(output, 1000);
    const match = /\n… (\d+) characters elided …\n/.exec(kept);
    expect(match?.[1]).toBe('200');
    expect(kept.replace(match?.[0] ?? '', '')).toBe('a'.repeat(500) + 'b'.repeat(500));
  });

  it('keeps nothing of the output at a limit of 0', () => {
    expect(headAndTail('0123456789', 0)).toBe('\n… 10 characters elided …\n');
  });

  it('keeps the last character at a limit of 1, and says "character" for one', () => {
    expect(headAndTail('0123456789', 1)).toBe('\n… 9 characters elided …\n9');
    expect(headAndTail('0123456789', 9)).toBe('0123\n… 1 character elided …\n56789');
  });
});

describe('commandFailureMessage — a failed command says why', () => {
  function failed(output: string, timedOut: boolean): CommandResult {
    return {
      exitCode: timedOut ? 124 : 1,
      stdout: '',
      stderr: output,
      output,
      timedOut,
      command: 'pnpm exec playwright test',
      cwd: '/tmp/project/frontend/main',
    };
  }

  it('names the harness timeout when the command was killed, even with no output', () => {
    expect(commandFailureMessage('main hydration', failed('', true), 12 * 60_000)).toBe(
      'main hydration failed (killed after 12 min by the harness timeout):\n',
    );
  });

  it('carries the head and tail of the output of a command that exited', () => {
    expect(commandFailureMessage('main hydration', failed('exited early', false), 12 * 60_000)).toBe(
      'main hydration failed:\nexited early',
    );
  });
});
