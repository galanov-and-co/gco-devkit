import { describe, expect, it } from 'vitest';
import type { CommandResult } from './exec.js';
import { countPlaywrightTests, playwrightTestFailed } from './t3.js';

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
