/**
 * The vitest JSON report reaches the §6.4 no-op counters through a file, not
 * stdout. Vitest 5's JSON reporter writes to `<root>/.vitest/json/output.json`
 * unless an output file is named, so a stdout parse counts 0 tests and the run
 * writes into the scaffold it was meant to only read.
 */

import { describe, expect, it } from 'vitest';
import { countTotalTests, vitestJsonArgs, type VitestJsonResult } from './exec.js';
import { countTestsForFile, vitestTestFailure } from './run.js';

const REPORT = JSON.stringify({
  numTotalTests: 3,
  testResults: [
    { name: '/p/tests/a.unit.test.ts', assertionResults: [{}, {}] },
    { name: '/p/tests/b.unit.test.ts', assertionResults: [{}] },
  ],
});

function withReport(report: string, stdout = 'JSON report written to /x'): VitestJsonResult {
  return {
    exitCode: 0,
    stdout,
    stderr: '',
    output: stdout,
    timedOut: false,
    command: 'pnpm exec vitest run --reporter=json',
    cwd: '/p',
    report,
  };
}

describe('vitestJsonArgs', () => {
  it('names the JSON output file so the reporter never writes under the project root', () => {
    expect(vitestJsonArgs(['run', '--config', 'vitest.unit.config.ts'], '/tmp/r/report.json')).toEqual([
      'exec',
      'vitest',
      'run',
      '--config',
      'vitest.unit.config.ts',
      '--reporter=json',
      '--outputFile.json=/tmp/r/report.json',
    ]);
  });
});

describe('counters read the report file, not stdout', () => {
  it('countTotalTests reads numTotalTests from the report', () => {
    expect(countTotalTests(withReport(REPORT))).toBe(3);
  });

  it('countTestsForFile attributes assertions from the report', () => {
    expect(countTestsForFile(withReport(REPORT), 'a.unit.test.ts')).toBe(2);
  });

  it('a missing report counts 0 even when stdout carries a report', () => {
    expect(countTotalTests(withReport('', REPORT))).toBe(0);
  });
});

describe('vitestTestFailure', () => {
  const report = (status: string, failureMessages: string[]): string =>
    JSON.stringify({
      startTime: 1763404000400,
      testResults: [
        {
          name: '/p/tests/c.integration.test.ts',
          assertionResults: [
            { title: 'the probed test', status, failureMessages },
            { title: 'a sibling', status: 'skipped', failureMessages: [] },
          ],
        },
      ],
    });

  it('returns the failure messages of the named test when it failed', () => {
    const result = withReport(report('failed', ['AssertionError: expected 404 to be 200']));
    expect(vitestTestFailure(result, 'the probed test')).toBe('AssertionError: expected 404 to be 200');
  });

  it('returns undefined when the named test passed, though its title and digits are in the report', () => {
    const result = withReport(report('passed', []));
    expect(result.report).toContain('the probed test');
    expect(result.report).toContain('400');
    expect(vitestTestFailure(result, 'the probed test')).toBeUndefined();
  });

  it('returns undefined for a test the report does not name, or a missing report', () => {
    expect(vitestTestFailure(withReport(report('failed', ['x'])), 'another test')).toBeUndefined();
    expect(vitestTestFailure(withReport(''), 'the probed test')).toBeUndefined();
  });
});
