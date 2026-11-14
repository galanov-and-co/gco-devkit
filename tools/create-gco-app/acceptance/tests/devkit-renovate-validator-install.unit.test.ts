/**
 * UNIT — devkit-ci's Renovate validator installs into a directory the job owns (gco-devkit#1231).
 *
 * `npx` keeps its install in /root/.npm/_npx/<hash>, which the fleet binds from the host per runner pair,
 * so it outlives the job. npx reuses a tree there once the top-level package is present. On 2026-11-14
 * (job 132584271474) such a tree lacked @opentelemetry/sdk-metrics and the validator died. The step now
 * installs into a fresh `mktemp -d` under $RUNNER_TEMP and runs the validator from that directory. The
 * step is EXECUTED here with a stub `npm` on PATH, to show where the install goes and what runs.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const stepRun = ((): string => {
  const doc = parseYaml(
    readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/devkit-ci.yml'), 'utf-8'),
  ) as { jobs: Record<string, { steps?: { name?: string; run?: string }[] }> };
  const step = doc.jobs['renovate-config']?.steps?.find(
    (s) => s.name === 'Validate the Renovate configs',
  );
  return step?.run ?? '';
})();

let scratch = '';
beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gco-renovate-validator-'));
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/**
 * Runs the step with a stub `npm` that records its arguments and lays out a validator that records its own.
 */
function runStep(runnerTemp: string): { npmArgs: string[]; validatorArgs: string[]; validatorDir: string } {
  const bin = path.join(scratch, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = path.join(scratch, 'log');
  writeFileSync(log, '');
  writeFileSync(
    path.join(bin, 'npm'),
    [
      '#!/bin/bash',
      'set -e',
      `printf 'npm %s\\n' "$*" >> '${log}'`,
      // The prefix is the argument after --prefix; the stub lays the validator out there.
      'while [ "$#" -gt 0 ]; do if [ "$1" = --prefix ]; then prefix="$2"; fi; shift; done',
      'mkdir -p "$prefix/node_modules/.bin"',
      'cat > "$prefix/node_modules/.bin/renovate-config-validator" <<STUB',
      '#!/bin/bash',
      `printf 'validator %s %s\\n' "$prefix" "\\$*" >> '${log}'`,
      'STUB',
      'chmod +x "$prefix/node_modules/.bin/renovate-config-validator"',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'npm'), 0o755);
  // A stub npx that fails loudly: the step must not reach it.
  writeFileSync(path.join(bin, 'npx'), '#!/bin/bash\necho "npx was called" >&2\nexit 97\n');
  chmodSync(path.join(bin, 'npx'), 0o755);
  execFileSync('bash', ['-e', '-c', stepRun], {
    cwd: DEVKIT_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, RUNNER_TEMP: runnerTemp },
  });
  const lines = readFileSync(log, 'utf-8').trim().split('\n');
  const npmLine = lines.find((l) => l.startsWith('npm ')) ?? '';
  const validatorLine = lines.find((l) => l.startsWith('validator ')) ?? '';
  const [, validatorDir = '', ...validatorArgs] = validatorLine.split(' ');
  return { npmArgs: npmLine.split(' ').slice(1), validatorArgs, validatorDir };
}

describe('devkit-ci Renovate validator install (gco-devkit#1231)', () => {
  it('installs renovate@<major> into a new directory under RUNNER_TEMP and runs the validator from it', () => {
    const runnerTemp = path.join(scratch, 'runner-temp');
    mkdirSync(runnerTemp);
    const { npmArgs, validatorArgs, validatorDir } = runStep(runnerTemp);
    expect(npmArgs[0]).toBe('install');
    const prefix = npmArgs[npmArgs.indexOf('--prefix') + 1] ?? '';
    expect(path.dirname(prefix)).toBe(runnerTemp);
    expect(npmArgs).toContain('--no-save');
    expect(npmArgs.some((a) => /^renovate@\d+$/.test(a))).toBe(true);
    expect(validatorDir).toBe(prefix);
    expect(validatorArgs).toEqual(['configs/renovate/default.json', 'renovate.json']);
  });

  it('a second run on the same RUNNER_TEMP gets a new, empty directory, never the first one', () => {
    const runnerTemp = path.join(scratch, 'runner-temp-reused');
    mkdirSync(runnerTemp);
    const first = runStep(runnerTemp).validatorDir;
    const second = runStep(runnerTemp).validatorDir;
    expect(second).not.toBe(first);
    expect(readdirSync(runnerTemp)).toHaveLength(2);
  });
});
