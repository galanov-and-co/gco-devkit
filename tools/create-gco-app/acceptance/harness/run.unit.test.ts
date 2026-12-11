import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandResult } from './exec.js';
import {
  findingsOnNewPackages,
  lockfilePackages,
  osvVulnerabilityTotal,
  parseVulnerabilities,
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
          "failed: Error: expect(locator).toBeVisible() failed / Locator: getByRole('heading', { name: 'main' }) / Expected: visible / Timeout: 15000ms / Error: element(s) not found / Call log: / - Expect \"toBeVisible\" with timeout 15000ms / - waiting for getByRole('heading', { name: 'main' }) @ smoke.e2e.test.ts:5",
      },
      {
        file: 'smoke.e2e.test.ts',
        title: 'website home page responds @smoke',
        project: 'chromium-mobile',
        outcome: 'unexpected',
        lastStatus: 'failed',
        firstFailure:
          "failed: Error: expect(locator).toBeVisible() failed / Locator: getByRole('heading', { name: 'main' }) / Expected: visible / Timeout: 15000ms / Error: element(s) not found / Call log: / - Expect \"toBeVisible\" with timeout 15000ms / - waiting for getByRole('heading', { name: 'main' }) @ smoke.e2e.test.ts:5",
      },
    ]);
    expect(tests.filter(({ outcome }) => outcome === 'expected')).toHaveLength(4);
    expect(tests.filter(({ outcome }) => outcome === 'expected').every(({ lastStatus }) => lastStatus === 'passed')).toBe(true);
    expect(tests.filter(({ outcome }) => outcome === 'expected').every((test) => !('firstFailure' in test))).toBe(true);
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

  /**
   * A Playwright 1.59.1 JSON report, as one run wrote it, with only its absolute paths replaced: six tests that each
   * failed their first attempt and passed their retry. A click under an overlay, from the test and from a helper file;
   * a `page.goto`, from the test and from a `beforeEach` hook, that ran into the test timeout; a `toHaveAttribute` that
   * ran out its own; and a `toEqual` whose diff is longer than 30 lines.
   */
  const flakyFirstAttempts = readFileSync(
    path.join(import.meta.dirname, 'fixtures', 'playwright-1.59-flaky-first-attempts.json'),
    'utf-8',
  );
  const firstFailures = (): Record<string, string | undefined> =>
    Object.fromEntries(playwrightTests(result(flakyFirstAttempts)).map((test) => [test.title, test.firstFailure]));

  it('reads every flaky test of the report with its first failed attempt', () => {
    expect(playwrightTests(result(flakyFirstAttempts)).map(({ title, outcome, lastStatus }) => [title, outcome, lastStatus])).toEqual([
      ['intercepted', 'flaky', 'passed'],
      ['helperClick', 'flaky', 'passed'],
      ['longDiff', 'flaky', 'passed'],
      ['gotoSlow', 'flaky', 'passed'],
      ['attr', 'flaky', 'passed'],
      ['hookGoto', 'flaky', 'passed'],
    ]);
  });

  it('names the pending action of a timed-out first attempt after the timeout, ends it at the code frame, and says where', () => {
    expect(firstFailures()['intercepted']).toBe(
      "timedOut: Test timeout of 3000ms exceeded. / Error: locator.click: Test timeout of 3000ms exceeded. / Call log: / - waiting for locator('button') / - locator resolved to <button>b</button> / - attempting click action / 2 × waiting for element to be visible, enabled and stable / - element is visible, enabled and stable / - scrolling into view if needed / - done scrolling / - <div></div> intercepts pointer events / - retrying click action / - waiting 20ms / 2 × waiting for element to be visible, enabled and stable / - element is visible, enabled and stable / - scrolling into view if needed / - done scrolling / - <div></div> intercepts pointer events / - retrying click action / - waiting 100ms / 6 × waiting for element to be visible, enabled and stable / - element is visible, enabled and stable / - scrolling into view if needed / - done scrolling / - <div></div> intercepts pointer events / - retrying click action / - waiting 500ms @ f.spec.js:7",
    );
    expect(firstFailures()['gotoSlow']).toBe(
      "timedOut: Test timeout of 2000ms exceeded. / Error: page.goto: net::ERR_ABORTED; maybe frame was detached? / Call log: / - navigating to \"http://10.255.255.1/\", waiting until \"load\" @ f.spec.js:20",
    );
  });

  it('ends an action made from a helper file at its `at <file>:<line>`, so the call log keeps the cause', () => {
    expect(firstFailures()['helperClick']).toBe(
      "timedOut: Test timeout of 3000ms exceeded. / Error: locator.click: Test timeout of 3000ms exceeded. / Call log: / - waiting for locator('button') / - locator resolved to <button>b</button> / - attempting click action / 2 × waiting for element to be visible, enabled and stable / - element is visible, enabled and stable / - scrolling into view if needed / - done scrolling / - <div></div> intercepts pointer events / - retrying click action / - waiting 20ms / 2 × waiting for element to be visible, enabled and stable / - element is visible, enabled and stable / - scrolling into view if needed / - done scrolling / - <div></div> intercepts pointer events / - retrying click action / - waiting 100ms / 6 × waiting for element to be visible, enabled and stable / - element is visible, enabled and stable / - scrolling into view if needed / - done scrolling / - <div></div> intercepts pointer events / - retrying click action / - waiting 500ms @ helper.js:2",
    );
  });

  it('names the pending action when the timeout struck in a hook, after the timeout line naming the hook', () => {
    expect(firstFailures()['hookGoto']).toBe(
      "timedOut: Test timeout of 2000ms exceeded while running \"beforeEach\" hook. / Error: page.goto: net::ERR_ABORTED; maybe frame was detached? / Call log: / - navigating to \"http://10.255.255.1/\", waiting until \"load\" @ f.spec.js:25",
    );
  });

  it("keeps a matcher error's Received line and the call log's last state", () => {
    expect(firstFailures()['attr']).toBe(
      "failed: Error: expect(locator).toHaveAttribute(expected) failed / Locator:  locator('button[popovertarget=\"lang-picker\"]') / Expected: \"false\" / Received: \"true\" / Timeout:  1000ms / Call log: / - Expect \"toHaveAttribute\" with timeout 1000ms / - waiting for locator('button[popovertarget=\"lang-picker\"]') / 5 × locator resolved to <button aria-expanded=\"true\" popovertarget=\"lang-picker\">b</button> / - unexpected value \"true\" @ f.spec.js:32",
    );
  });

  it('keeps the first 20 and last 10 lines of a longer error around a marker naming the lines left out', () => {
    const failure = firstFailures()['longDiff']!;
    expect(failure).toBe(
      "failed: Error: expect(received).toEqual(expected) // deep equality / - Expected  - 20 / + Received  + 20 / Array [ / 44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / -   44, / … (35 lines) … / +   48, / 44, / +   48, / 44, / +   48, / 44, / +   48, / 44, / +   48, / ] @ f.spec.js:16",
    );
    expect(failure.split(' / ')).toHaveLength(31);
  });

  it('names the pending action, not a teardown error after it', () => {
    const output = oneTest('flaky', [
      {
        status: 'timedOut',
        errors: [
          { message: 'Test timeout of 2000ms exceeded.' },
          { message: "Error: locator.click: Test timeout of 2000ms exceeded.\nCall log:\n  - waiting for locator('button')" },
          { message: 'Error: the afterEach hook failed' },
        ],
      },
      { status: 'passed', errors: [] },
    ]);
    expect(playwrightTests(result(output))[0]?.firstFailure).toBe(
      "timedOut: Test timeout of 2000ms exceeded. / Error: locator.click: Test timeout of 2000ms exceeded. / Call log: / - waiting for locator('button')",
    );
  });

  it('reads `error` when the attempt has no `errors`, or an empty one, and cuts a long line', () => {
    const report = JSON.parse(flakyFirstAttempts) as {
      suites: { specs: { title: string; tests: { results: { error?: unknown; errors?: unknown[] }[] }[] }[] }[];
    };
    const attempts = report.suites.flatMap(({ specs }) =>
      specs.flatMap(({ title, tests }) => tests.map(({ results }) => ({ title, first: results[0]! }))),
    );
    const attr = attempts.find(({ title }) => title === 'attr')!.first;
    delete attr.errors;
    const intercepted = attempts.find(({ title }) => title === 'intercepted')!.first;
    intercepted.error = { message: `Error: ${'x'.repeat(400)}` };
    intercepted.errors = [];
    const failures = Object.fromEntries(
      playwrightTests(result(JSON.stringify(report))).map((test) => [test.title, test.firstFailure]),
    );
    expect(failures['attr']).toBe(firstFailures()['attr']);
    expect(failures['intercepted']).toBe(`timedOut: Error: ${'x'.repeat(293)}…`);
  });

  it('takes the first failed attempt of several, not a later one', () => {
    const output = oneTest('flaky', [
      { status: 'failed', errors: [{ message: 'Error: the first failure' }] },
      { status: 'timedOut', errors: [{ message: 'Error: the second failure' }] },
      { status: 'passed', errors: [] },
    ]);
    expect(playwrightTests(result(output))[0]?.firstFailure).toBe('failed: Error: the first failure');
  });

  it('reads no failure from a skipped attempt', () => {
    const output = oneTest('skipped', [{ status: 'skipped', errors: [] }]);
    expect(playwrightTests(result(output))).toEqual([
      {
        file: 'offer.e2e.test.ts',
        title: 'stays dismissed @smoke',
        project: 'chromium-desktop',
        outcome: 'skipped',
        lastStatus: 'skipped',
      },
    ]);
  });

  it("ends the message at the code frame's marked line when the failing call is on the file's first line", () => {
    const message = "Error: locator.click: Target closed\n\n> 1 | await page.locator('button').click();\n    |                                 ^\n  2 | ";
    const output = oneTest('flaky', [{ status: 'failed', errors: [{ message }] }, { status: 'passed', errors: [] }]);
    expect(playwrightTests(result(output))[0]?.firstFailure).toBe('failed: Error: locator.click: Target closed');
  });

  /** The `firstFailure` of a failed attempt whose error is `count` numbered lines. */
  const failureOfLines = (count: number): string | undefined => {
    const message = Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n');
    const output = oneTest('flaky', [{ status: 'failed', errors: [{ message }] }, { status: 'passed', errors: [] }]);
    return playwrightTests(result(output))[0]?.firstFailure;
  };

  it('keeps an error of 30 lines whole, and cuts one of 31 around the marker', () => {
    expect(failureOfLines(30)).toBe(
      `failed: ${Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join(' / ')}`,
    );
    expect(failureOfLines(31)).toBe(
      `failed: ${[
        ...Array.from({ length: 20 }, (_, index) => `line ${index + 1}`),
        '… (1 line) …',
        ...Array.from({ length: 10 }, (_, index) => `line ${index + 22}`),
      ].join(' / ')}`,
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

/**
 * The SSR row's `scan:osv` step (gco-devkit#1858), held against real osv-scanner 2.7.1 output: `mode:ssr` on a
 * website scaffold when it installed `workers-og` (red), and after it stopped (green). Both are from published-
 * dependency scaffolds, phase-47/ssr-og logs 03 and 25 of the gco-evidence DO plan run.
 */
describe('scan:osv findings on packages new to the lockfile', () => {
  const scan = (name: string, exitCode: number): CommandResult => ({
    ...result(readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf-8')),
    exitCode,
    command: 'pnpm run scan:osv',
  });
  const red = scan('osv-scanner-2.7.1-ssr-workers-og.txt', 1);
  const green = scan('osv-scanner-2.7.1-ssr-prerendered-og.txt', 0);

  it('reads the vulnerability table off its header, and the summary count', () => {
    expect(parseVulnerabilities(red)).toEqual([
      {
        osvUrl: 'https://osv.dev/GHSA-wx4j-mvgx-mqwp',
        ecosystem: 'npm',
        packageName: 'satori',
        version: '0.15.2',
      },
    ]);
    expect(osvVulnerabilityTotal(red)).toBe(1);
    expect(parseVulnerabilities(green)).toEqual([]);
    expect(osvVulnerabilityTotal(green)).toBe(0);
    expect(osvVulnerabilityTotal(result('Scanning dir ./\n'))).toBeUndefined();
  });

  it('names every finding on a package the switch added, and none on a package already there', () => {
    const before = new Set(['astro@7.4.13', 'satori@0.63.2']);
    const after = new Set([...before, 'workers-og@0.0.27', 'satori@0.15.2']);
    expect(findingsOnNewPackages(red, before, after)).toEqual([
      'vulnerability https://osv.dev/GHSA-wx4j-mvgx-mqwp: satori@0.15.2',
      'licence violation UNKNOWN: workers-og@0.0.27',
    ]);
    // The same findings on packages the lockfile held before the switch belong to other rows.
    expect(findingsOnNewPackages(red, after, after)).toEqual([]);
    expect(findingsOnNewPackages(green, before, new Set([...before, '@astrojs/cloudflare@14.4.9']))).toEqual([]);
  });

  it('fails a scan whose findings it cannot read, so a changed table never passes as clean', () => {
    const after = new Set(['astro@7.4.13', 'workers-og@0.0.27', 'satori@0.15.2']);
    // The summary counts a vulnerability, but the table's header no longer reads: even when every package is old,
    // the step cannot tell, so it fails.
    const renamed = { ...red, output: red.output.replace('OSV URL', 'OSV LINK') };
    expect(parseVulnerabilities(renamed)).toEqual([]);
    expect(findingsOnNewPackages(renamed, after, after)).toEqual([
      'unread: the summary counts 1 known vulnerability, but no row of the vulnerability table was read',
    ]);
    // A failed scan with no row of either table read.
    const bare = { ...green, exitCode: 1 };
    expect(findingsOnNewPackages(bare, after, after)).toEqual([
      'unread: scan:osv exited 1, but no vulnerability or licence-violation row was read',
    ]);
  });

  it('reads name@version keys from the project document of a pnpm lockfile, without peer suffixes', () => {
    const lockfile = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    devDependencies:',
      '      satori:',
      "        specifier: 'catalog:'",
      '        version: 0.63.2',
      'packages:',
      '  satori@0.63.2:',
      '    resolution: {integrity: sha512-x}',
      "  '@astrojs/cloudflare@14.4.9':",
      '    resolution: {integrity: sha512-y}',
      'snapshots:',
      "  '@astrojs/cloudflare@14.4.9(astro@7.4.13)': {}",
      '',
    ].join('\n');
    expect([...lockfilePackages(lockfile)].sort()).toEqual(['@astrojs/cloudflare@14.4.9', 'satori@0.63.2']);
  });
});
