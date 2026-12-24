/**
 * `renovate-run-result.mjs`: the read of Renovate's log file after each Renovate step of gco-devkit's Renovate run
 * (gco-portfolio's `devkit-renovate.yml`).
 *
 * Each case runs the script as the workflow runs it, `node renovate-run-result.mjs <log>`, with `GITHUB_OUTPUT`
 * pointed at a file of the case's own, and reads its exit code, its stdout and stderr, and that file.
 *
 * THE REAL LINE. `LOCAL_RUN` is the whole log file of a local run of Renovate 43.288.0, the version
 * gco-devkit's Renovate workflow then pinned, in its own image, with the log file set as the workflow sets it:
 *
 *   docker run --rm -v <repo>:/usr/src/app -v <out>:/tmp/renovate-log -w /usr/src/app -e LOG_LEVEL=info \
 *     -e RENOVATE_LOG_FILE=/tmp/renovate-log/renovate.log -e RENOVATE_LOG_FILE_LEVEL=info \
 *     ghcr.io/renovatebot/renovate:43.288.0 renovate --platform=local --dry-run=full
 *
 * over a one-commit repository whose `package.json` pins one npm dependency. The local platform always runs a lookup
 * dry run, so Renovate never sets the repository's result there, and its `Repository finished` record carries no
 * `result`. The record's envelope, field names and JSON-lines format are the real ones. `RECORD` adds the fields the
 * measured abort carried, as gco-devkit's Renovate run logged them (`cloned: true`, `result: repository-changed`,
 * `status: onboarded`, `enabled: true`, `onboarded: true`), with the result each case needs.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../acceptance/harness/devkit-root.js';
import { ABORT_RESULT, FINISHED, FIXED_LINES } from './renovate-run-result.mjs';

const SCRIPT = path.join(DEVKIT_ROOT, 'tools/create-gco-app/scripts/renovate-run-result.mjs');

/** The log file of the local Renovate 43.288.0 run, verbatim. */
const LOCAL_RUN = [
  '{"name":"renovate","hostname":"9a45bfb3028b","pid":9,"level":30,"logContext":"2594b0f3-db35-4e0a-ab2e-3c0f56f34ab5","renovateVersion":"43.288.0","msg":"Renovate started","time":"2026-11-23T01:38:29.928Z","v":0}',
  '{"name":"renovate","hostname":"9a45bfb3028b","pid":9,"level":30,"logContext":"2594b0f3-db35-4e0a-ab2e-3c0f56f34ab5","repository":"local","renovateVersion":"43.288.0","msg":"Repository started","time":"2026-11-23T01:38:30.005Z","v":0}',
  '{"name":"renovate","hostname":"9a45bfb3028b","pid":9,"level":30,"logContext":"2594b0f3-db35-4e0a-ab2e-3c0f56f34ab5","repository":"local","baseBranch":"","stats":{"managers":{"npm":{"fileCount":1,"depCount":1}},"total":{"fileCount":1,"depCount":1}},"msg":"Dependency extraction complete","time":"2026-11-23T01:38:30.088Z","v":0}',
  '{"name":"renovate","hostname":"9a45bfb3028b","pid":9,"level":30,"logContext":"2594b0f3-db35-4e0a-ab2e-3c0f56f34ab5","repository":"local","durationMs":244,"msg":"Repository finished","time":"2026-11-23T01:38:30.247Z","v":0}',
  '{"name":"renovate","hostname":"9a45bfb3028b","pid":9,"level":30,"logContext":"2594b0f3-db35-4e0a-ab2e-3c0f56f34ab5","msg":"Renovate was run at log level \\"info\\". Set LOG_LEVEL=debug in environment variables to see extended debug logs.","time":"2026-11-23T01:38:30.249Z","v":0}',
  '',
].join('\n');

const REAL_FINISHED = LOCAL_RUN.split('\n').find((l) => l.includes('"msg":"Repository finished"'))!;

/** The real record with the measured abort's fields, `result` set to `result`. */
const RECORD = (result: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    ...(JSON.parse(REAL_FINISHED) as Record<string, unknown>),
    repository: 'galanov-and-co/gco-devkit',
    cloned: true,
    result,
    status: 'onboarded',
    enabled: true,
    onboarded: true,
    ...extra,
  });

const OTHER = (msg: string): string =>
  JSON.stringify({
    name: 'renovate',
    level: 30,
    repository: 'galanov-and-co/gco-devkit',
    msg,
    v: 0,
  });

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-renovate-run-result-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let n = 0;
interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
}

/** Runs the script on `log` (a file holding it, or no file when `undefined`), as the workflow step runs it. */
function run(log: string | undefined, env: Record<string, string> = {}): Run {
  n += 1;
  const file = path.join(scratch, `renovate-${n}.log`);
  if (log !== undefined) writeFileSync(file, log);
  return runOn(file, env);
}

/** Runs the script on the path `file`. */
function runOn(file: string, env: Record<string, string> = {}, script = SCRIPT): Run {
  n += 1;
  const out = path.join(scratch, `output-${n}`);
  const summary = path.join(scratch, `summary-${n}`);
  const envFile = path.join(scratch, `env-${n}`);
  for (const f of [out, summary, envFile]) writeFileSync(f, '');
  const r = spawnSync(process.execPath, [script, file], {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_ENV: envFile,
      ...env,
    },
  });
  expect(readFileSync(summary, 'utf8')).toBe('');
  expect(readFileSync(envFile, 'utf8')).toBe('');
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    output: readFileSync(out, 'utf8'),
  };
}

const RETRY = { RETRY: 'true' };

describe('renovate-run-result.mjs: the first read', () => {
  it('reads the real record of a local Renovate 43.288.0 run, which carries no result, as no abort', () => {
    expect(REAL_FINISHED).toBeDefined();
    const r = run(LOCAL_RUN);
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=false\n');
    expect(r.stdout).not.toMatch(/::warning::/);
  });

  it('on repository-changed writes aborted=true and warns that the run retries once', () => {
    const r = run([OTHER('Repository started'), RECORD(ABORT_RESULT), ''].join('\n'));
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=true\n');
    const warnings = r.stdout.split('\n').filter((l) => l.startsWith('::warning::'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('abandoned the repository (repository-changed)');
    expect(warnings[0]).toMatch(/retries once/);
  });

  it('reads the log when the script is run through a symlink', () => {
    const link = path.join(scratch, 'linked-renovate-run-result.mjs');
    symlinkSync(SCRIPT, link);
    const file = path.join(scratch, 'linked.log');
    writeFileSync(file, [RECORD(ABORT_RESULT), ''].join('\n'));
    const r = runOn(file, {}, link);
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=true\n');
  });

  it('on done writes aborted=false and no warning', () => {
    const r = run([RECORD('done'), ''].join('\n'));
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=false\n');
    expect(r.stdout).not.toMatch(/::warning::/);
  });

  it('takes the last of two records: done after repository-changed is no abort, and the reverse is one', () => {
    const doneLast = run([RECORD(ABORT_RESULT), RECORD('done'), ''].join('\n'));
    expect(doneLast.output).toBe('aborted=false\n');
    const abortLast = run([RECORD('done'), RECORD(ABORT_RESULT), ''].join('\n'));
    expect(abortLast.output).toBe('aborted=true\n');
  });

  it('fails with an ::error:: and writes no output when the file cannot be read, missing or a directory', () => {
    const directory = path.join(scratch, 'a-directory');
    mkdirSync(directory);
    for (const r of [run(undefined), runOn(directory)]) {
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/^::error::.*could not be read/m);
      expect(r.output).toBe('');
    }
  });

  it(`fails with an ::error:: and writes no output when no line is a ${FINISHED} record`, () => {
    const r = run(
      [OTHER('Repository started'), OTHER('Dependency extraction complete'), ''].join('\n'),
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^::error::/m);
    expect(r.output).toBe('');
  });

  it('skips lines that are not JSON, or not an object, around the record', () => {
    const r = run(
      [
        'not json',
        '{"msg":"Repository finished",',
        RECORD(ABORT_RESULT),
        '"Repository finished"',
        'null',
        '[1,2]',
        '{ truncated',
        '',
      ].join('\n'),
    );
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=true\n');
  });
});

describe('renovate-run-result.mjs: the retry read (RETRY=true)', () => {
  it('on a second repository-changed warns that the retry aborted too and nothing more runs', () => {
    const r = run([RECORD(ABORT_RESULT), RECORD(ABORT_RESULT), ''].join('\n'), RETRY);
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=true\n');
    const warnings = r.stdout.split('\n').filter((l) => l.startsWith('::warning::'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/retry aborted too/);
    expect(warnings[0]).toMatch(/nothing more runs/);
    expect(warnings[0]).not.toMatch(/retries once/);
  });

  it('on the retry finishing writes aborted=false and no warning', () => {
    const r = run([RECORD(ABORT_RESULT), RECORD('done'), ''].join('\n'), RETRY);
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=false\n');
    expect(r.stdout).not.toMatch(/::warning::/);
  });

  it("fails with an ::error:: when the file holds the first pass's record alone, as after a retry that crashed", () => {
    const r = run([RECORD(ABORT_RESULT), ''].join('\n'), RETRY);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^::error::/m);
    expect(r.stdout).not.toMatch(/::warning::/);
    expect(r.output).toBe('');
  });
});

describe('renovate-run-result.mjs: no text from the log reaches a workflow command', () => {
  const HOSTILE = 'x\n::error::planted\r::warning::planted%0A::set-output name=aborted::true';
  const NOISE = [`::warning::planted`, `::error::planted\r::error::planted`, OTHER(HOSTILE)];
  const FIELDS = { repository: HOSTILE, status: HOSTILE, extra: HOSTILE };
  const abort = RECORD(ABORT_RESULT, FIELDS);
  const done = RECORD(HOSTILE, FIELDS);
  const lines = (...records: string[]): string =>
    [...NOISE, ...records, '::error::planted', ''].join('\n');

  const EXITS: readonly (readonly [
    string,
    string | undefined,
    Record<string, string>,
    number,
    string,
  ])[] = [
    ['an unreadable file', undefined, {}, 1, ''],
    ['no record', lines(), {}, 1, ''],
    ['a retry read with one record', lines(abort), RETRY, 1, ''],
    ['the first read of an abort', lines(abort), {}, 0, 'aborted=true\n'],
    ['the retry read of an abort', lines(abort, abort), RETRY, 0, 'aborted=true\n'],
    ['the first read of another result', lines(done), {}, 0, 'aborted=false\n'],
    ['the retry read of another result', lines(abort, done), RETRY, 0, 'aborted=false\n'],
  ];

  for (const [label, log, env, status, output] of EXITS) {
    it(`${label} prints only the script's fixed lines, and nothing of the log`, () => {
      const r = run(log, env);
      expect(r.status).toBe(status);
      expect(r.output).toBe(output);
      const printed = r.stdout.split(/\r\n|\n|\r/).filter((l) => l !== '');
      expect(printed).toHaveLength(1);
      expect(FIXED_LINES).toContain(printed[0]);
      expect(r.stderr).not.toContain('planted');
    });
  }

  it('a result that is not a string is no abort, and is not printed', () => {
    const r = run(`${RECORD(ABORT_RESULT, { result: { planted: HOSTILE } })}\n`);
    expect(r.status).toBe(0);
    expect(r.output).toBe('aborted=false\n');
    for (const stream of [r.stdout, r.stderr]) expect(stream).not.toContain('planted');
  });
});
