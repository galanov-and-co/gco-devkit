/**
 * The per-file times reporter CI uses is appended to the config's reporters, so the skip reporter stays on beside it.
 * A CLI `--reporter` would replace the config's list and drop the skip reporter.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { TestModule, Vitest } from 'vitest/node';
import {
  acceptanceReporters,
  fileSeconds,
  FileTimesReporter,
  JSON_REPORT_ENV,
} from './reporters.js';

const SKIPS = { reporter: 'no-unexpected-skips' };

function reporters(env: Record<string, string | undefined>) {
  return acceptanceReporters({
    env,
    allowSkipsEnv: 'GCO_ACCEPTANCE_ALLOW_SKIPS',
    noUnexpectedSkips: () => SKIPS,
  });
}

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-reporters-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('acceptanceReporters', () => {
  it('keeps the skip reporter on when the times reporter is added', () => {
    const list = reporters({ [JSON_REPORT_ENV]: '/out/shared-1.json' });
    expect(list).toHaveLength(3);
    expect(list.slice(0, 2)).toEqual(['default', SKIPS]);
    expect(list[2]).toBeInstanceOf(FileTimesReporter);
  });

  it('adds no times reporter when the variable is unset or empty', () => {
    expect(reporters({})).toEqual(['default', SKIPS]);
    expect(reporters({ [JSON_REPORT_ENV]: '' })).toEqual(['default', SKIPS]);
  });

  it('drops only the skip reporter under the allow-skips escape hatch', () => {
    const list = reporters({ GCO_ACCEPTANCE_ALLOW_SKIPS: '1', [JSON_REPORT_ENV]: '/out/a.json' });
    expect(list).toHaveLength(2);
    expect(list[0]).toBe('default');
    expect(list[1]).toBeInstanceOf(FileTimesReporter);
  });
});

describe('FileTimesReporter', () => {
  const diagnostic = {
    environmentSetupDuration: 1,
    prepareDuration: 2,
    setupDuration: 3,
    collectDuration: 4,
    // A beforeAll that builds a scaffold is here, not in any test's own duration.
    duration: 61_990,
  };

  it('counts setup, collection and every hook, not only the tests', () => {
    expect(fileSeconds(diagnostic)).toBe(62);
  });

  it('writes each file relative to the config root, sorted', () => {
    const out = path.join(scratch, 'nested', 'times.json');
    const reporter = new FileTimesReporter(out);
    reporter.onInit({ config: { root: '/repo/tools/app' } } as unknown as Vitest);
    const module = (file: string, state: string) =>
      ({
        moduleId: `/repo/tools/app/${file}`,
        state: () => state,
        diagnostic: () => diagnostic,
      }) as unknown as TestModule;
    reporter.onTestRunEnd([
      module('acceptance/tests/run-b.acceptance.test.ts', 'failed'),
      module('acceptance/tests/a.acceptance.test.ts', 'passed'),
    ]);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      files: [
        { file: 'acceptance/tests/a.acceptance.test.ts', state: 'passed', seconds: 62 },
        { file: 'acceptance/tests/run-b.acceptance.test.ts', state: 'failed', seconds: 62 },
      ],
    });
  });
});
