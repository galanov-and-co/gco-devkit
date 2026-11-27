import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandResult } from './exec.js';
import {
  countPlaywrightTests,
  countSvelteCheckFiles,
  commandFailureMessage,
  headAndTail,
  playwrightFailures,
  playwrightTestFailed,
  playwrightTests,
  rowGate,
  runRowKeys,
  VISUAL_ROW_KEYS,
  HERMES_EXPORT_ROW_KEYS,
  type RowRegistrar,
} from './run.js';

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

/**
 * `playwrightFailures` names each unexpected test for the live smoke row's
 * failure message (gco-devkit#552). The fixture is REAL Playwright 1.61.1
 * `--reporter=json` stdout from that row on 2026-09-24, run against the
 * full-multi-stack live stack; only the temp-dir and node path prefixes were
 * rewritten. It holds two unexpected tests (the website home probe on both
 * projects) beside four expected ones.
 */
describe('playwrightFailures', () => {
  const captured = readFileSync(
    path.join(import.meta.dirname, 'fixtures', 'playwright-1.x-smoke-two-failures.txt'),
    'utf-8',
  );

  function report(tests: unknown[]): string {
    return (
      '[global-setup] base: http://localhost:3000\n' +
      JSON.stringify({
        config: { version: '1.61.1' },
        suites: [{ title: 'smoke.e2e.test.ts', specs: [{ title: 'probe @smoke', tests }] }],
        errors: [],
        stats: { expected: 0, unexpected: 1 },
      })
    );
  }

  it('names both unexpected tests of the captured report, with project and first error line', () => {
    expect(playwrightFailures({ ...result(captured), stdout: captured, stderr: '' })).toEqual([
      {
        title: 'website home page responds @smoke',
        project: 'chromium-desktop',
        error: 'Error: expect(locator).toBeVisible() failed',
      },
      {
        title: 'website home page responds @smoke',
        project: 'chromium-mobile',
        error: 'Error: expect(locator).toBeVisible() failed',
      },
    ]);
  });

  it('leaves out expected, flaky and skipped tests', () => {
    const output = report([
      { projectName: 'desktop', status: 'expected', results: [{ status: 'passed' }] },
      {
        projectName: 'desktop',
        status: 'flaky',
        results: [{ status: 'failed', error: { message: 'Error: first try' } }, { status: 'passed' }],
      },
      { projectName: 'mobile', status: 'skipped', results: [{ status: 'skipped' }] },
    ]);
    expect(playwrightFailures(result(output))).toEqual([]);
  });

  it('takes the last attempt, and says so when it carries no error message', () => {
    const output = report([
      {
        projectName: 'mobile',
        status: 'unexpected',
        results: [
          { status: 'failed', error: { message: 'Error: first attempt' } },
          { status: 'timedOut', error: { message: '\n\u001b[31mTest timeout of 60000ms exceeded.\u001b[39m\n' } },
        ],
      },
      { projectName: 'desktop', status: 'unexpected', results: [{ status: 'interrupted' }] },
    ]);
    expect(playwrightFailures(result(output))).toEqual([
      { title: 'probe @smoke', project: 'mobile', error: 'Test timeout of 60000ms exceeded.' },
      { title: 'probe @smoke', project: 'desktop', error: '(no error message)' },
    ]);
  });

  it('returns nothing when no Playwright report parses', () => {
    expect(playwrightFailures(result('Error: global setup failed\n{"docker":"x"}'))).toEqual([]);
  });
});

/**
 * `playwrightTests` lists every test by file, title and project, for rows that require named tests: selected under
 * `--list`, passed in each project after a run.
 */
describe('playwrightTests', () => {
  const captured = readFileSync(
    path.join(import.meta.dirname, 'fixtures', 'playwright-1.x-smoke-two-failures.txt'),
    'utf-8',
  );

  it('reads each test of the captured report with its file, project, verdict and last status', () => {
    const tests = playwrightTests({ ...result(captured), stdout: captured, stderr: '' });
    expect(tests).toHaveLength(6);
    expect(new Set(tests.map(({ file }) => file))).toEqual(new Set(['smoke.e2e.test.ts']));
    expect(
      tests.filter(({ title }) => title === 'website home page responds @smoke'),
    ).toEqual([
      {
        file: 'smoke.e2e.test.ts',
        title: 'website home page responds @smoke',
        project: 'chromium-desktop',
        outcome: 'unexpected',
        lastStatus: 'failed',
        firstFailure:
          "failed: Error: expect(locator).toBeVisible() failed / Locator: getByRole('heading', { name: 'main' }) / Expected: visible / Timeout: 15000ms / Error: element(s) not found / Call log:",
      },
      {
        file: 'smoke.e2e.test.ts',
        title: 'website home page responds @smoke',
        project: 'chromium-mobile',
        outcome: 'unexpected',
        lastStatus: 'failed',
        firstFailure:
          "failed: Error: expect(locator).toBeVisible() failed / Locator: getByRole('heading', { name: 'main' }) / Expected: visible / Timeout: 15000ms / Error: element(s) not found / Call log:",
      },
    ]);
    expect(tests.filter(({ outcome }) => outcome === 'expected')).toHaveLength(4);
    expect(tests.filter(({ outcome }) => outcome === 'expected').every(({ lastStatus }) => lastStatus === 'passed')).toBe(true);
  });

  it('reads a listed test, which has no attempt, without a last status', () => {
    const output = JSON.stringify({
      suites: [
        {
          title: 'picker.e2e.test.ts',
          specs: [
            {
              title: 'opens @smoke',
              file: 'picker.e2e.test.ts',
              tests: [{ projectName: 'chromium-desktop', status: 'expected', results: [] }],
            },
          ],
        },
      ],
      stats: { expected: 0 },
    });
    expect(playwrightTests(result(output))).toEqual([
      { file: 'picker.e2e.test.ts', title: 'opens @smoke', project: 'chromium-desktop', outcome: 'expected' },
    ]);
  });

  /** A report holding one test, in `chromium-desktop`, whose attempts are `results`. */
  const oneTest = (status: string, results: unknown[]): string =>
    JSON.stringify({
      suites: [
        {
          title: 'offer.e2e.test.ts',
          specs: [
            {
              title: 'stays dismissed @smoke',
              file: 'offer.e2e.test.ts',
              tests: [{ projectName: 'chromium-desktop', status, results }],
            },
          ],
        },
      ],
      stats: { expected: 0 },
    });

  it('names the pending action of a flaky test whose first attempt timed out, which the passing retry hides', () => {
    // Playwright 1.59's shape for a timed-out attempt: `error` is `errors[0]`, the bare test timeout; the action that
    // was pending when it struck is the next error, with its call log.
    const timeout = { message: '\u001b[31mTest timeout of 2000ms exceeded.\u001b[39m' };
    const action = {
      message:
        "Error: locator.click: Test timeout of 2000ms exceeded.\nCall log:\n\u001b[2m  - waiting for locator('#missing')\u001b[22m\n",
    };
    const output = oneTest('flaky', [
      { status: 'timedOut', error: timeout, errors: [timeout, action] },
      { status: 'failed', error: { message: 'Error: the later failure' }, errors: [{ message: 'Error: the later failure' }] },
      { status: 'passed', errors: [] },
    ]);
    expect(playwrightTests(result(output))).toEqual([
      {
        file: 'offer.e2e.test.ts',
        title: 'stays dismissed @smoke',
        project: 'chromium-desktop',
        outcome: 'flaky',
        lastStatus: 'passed',
        firstFailure:
          "timedOut: Error: locator.click: Test timeout of 2000ms exceeded. / Call log: / - waiting for locator('#missing')",
      },
    ]);
  });

  it("keeps a matcher error's Received line, and reads `error` when the attempt has no `errors`", () => {
    const message = [
      'Error: \u001b[2mexpect(\u001b[22mlocator).toHaveAttribute(expected) failed',
      '',
      "Locator: locator('button[popovertarget=\"lang-picker\"]')",
      'Expected: "false"',
      'Received: "true"',
      'Timeout: 15000ms',
      'Call log:',
      '  - waiting for the locator',
    ].join('\n');
    const output = oneTest('flaky', [{ status: 'failed', error: { message } }, { status: 'passed' }]);
    expect(playwrightTests(result(output))[0]?.firstFailure).toBe(
      'failed: Error: expect(locator).toHaveAttribute(expected) failed / Locator: locator(\'button[popovertarget="lang-picker"]\') / Expected: "false" / Received: "true" / Timeout: 15000ms / Call log:',
    );
  });

  it('keeps the bare test timeout when it is the only error', () => {
    const timeout = { message: 'Test timeout of 60000ms exceeded.' };
    const output = oneTest('flaky', [{ status: 'timedOut', error: timeout, errors: [timeout] }, { status: 'passed' }]);
    expect(playwrightTests(result(output))[0]?.firstFailure).toBe('timedOut: Test timeout of 60000ms exceeded.');
  });

  it('returns nothing when no Playwright report parses', () => {
    expect(playwrightTests(result('{"suites":[]}'))).toEqual([]);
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
          '1785904547113 START "/tmp/project/website/main"\n' +
            '1785904547234 COMPLETED 2009 FILES 0 ERRORS 0 WARNINGS 0 FILES_WITH_PROBLEMS\n',
        ),
      ),
    ).toBe(2009);
  });

  it('reads the file count from the human summary (CI shape)', () => {
    expect(
      countSvelteCheckFiles(
        result(
          'Loading svelte-check in workspace: /tmp/project/website/main\n' +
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
      cwd: '/tmp/project/website/main',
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

describe('VISUAL_ROW_KEYS — the website rows run-website-visual registers', () => {
  const testApi: RowRegistrar = { skipIf: () => () => undefined };

  it('names only rows RUN_ROWS.website declares, each once', () => {
    const website = runRowKeys()
      .filter((row) => row.startsWith('website/'))
      .map((row) => row.slice('website/'.length).split(' ')[0]);
    expect(VISUAL_ROW_KEYS.length).toBeGreaterThan(0);
    expect(new Set(VISUAL_ROW_KEYS).size).toBe(VISUAL_ROW_KEYS.length);
    for (const key of VISUAL_ROW_KEYS) expect(website, key).toContain(key);
  });

  it.each([['only'], ['except']] as const)('an unknown key in %s throws at collection', (kind) => {
    expect(() => rowGate('website', testApi, { battery: 'full', [kind]: [...VISUAL_ROW_KEYS, 'vrt:check:renamed'] })).toThrow(
      'the website row scope names vrt:check:renamed, which RUN_ROWS.website does not declare',
    );
  });
});

describe('HERMES_EXPORT_ROW_KEYS — the mobile rows run-mobile-hermes-export registers', () => {
  it('names only rows RUN_ROWS.mobile declares, each once', () => {
    const mobile = runRowKeys()
      .filter((row) => row.startsWith('mobile/'))
      .map((row) => row.slice('mobile/'.length).split(' ')[0]);
    expect(HERMES_EXPORT_ROW_KEYS.length).toBeGreaterThan(0);
    expect(new Set(HERMES_EXPORT_ROW_KEYS).size).toBe(HERMES_EXPORT_ROW_KEYS.length);
    for (const key of HERMES_EXPORT_ROW_KEYS) expect(mobile, key).toContain(key);
  });
});
