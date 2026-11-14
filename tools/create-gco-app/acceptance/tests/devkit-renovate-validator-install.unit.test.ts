/**
 * UNIT — devkit-ci's Renovate validator installs into a directory the job owns (gco-devkit#1231).
 *
 * `npx` keeps its tree in /root/.npm/_npx/<hash>, which the fleet binds from the host per runner pair: it
 * carries what earlier jobs left there and the host's reclaimer ages it. On 2026-11-14 (job 132584271474)
 * the tree npx ran lacked @opentelemetry/sdk-metrics and the validator died. The step now installs into a
 * fresh `mktemp -d` under $RUNNER_TEMP and runs the validator from that directory. The step is EXECUTED here
 * with a stub `npm` on PATH, to show where the install goes and what runs.
 *
 * The stub hands every `npm config` call to the real npm, and at `install` it asks the real npm for
 * `min-release-age` with the install's own working directory and flags. That reads the gate the install would
 * honour, without the network: a `--prefix` install reads `<prefix>/.npmrc`, not the checkout's.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
let realNpm = '';
/** The environment every npm here runs in: no inherited npm config, and a HOME of its own. */
let cleanEnv: NodeJS.ProcessEnv = {};
beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gco-renovate-validator-'));
  realNpm = execFileSync('bash', ['-c', 'command -v npm'], { encoding: 'utf-8' }).trim();
  const home = path.join(scratch, 'home');
  mkdirSync(home);
  // A package manager running this suite exports its own config as npm_config_*, which npm would read
  // above every .npmrc; drop it so only the files decide.
  cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.toLowerCase().startsWith('npm_config_')),
  );
  cleanEnv['HOME'] = home;
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

interface StepResult {
  status: number | null;
  stderr: string;
  npmArgs: string[];
  /** The directory npm installed into: `--prefix`, or its working directory without one. */
  installDir: string;
  /** `min-release-age` as the real npm resolves it in the install's own context. */
  installGate: string;
  validatorDir: string;
  /** The validator's arguments, resolved against its working directory. */
  validatorFiles: string[];
}

/**
 * Runs the step with a stub `npm` that records its arguments and lays out a validator that records its own.
 */
function runStep(
  runnerTemp: string | undefined,
  opts: { re2?: boolean; validatorExit?: number } = {},
): StepResult {
  const bin = path.join(scratch, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = path.join(scratch, 'log');
  writeFileSync(log, '');
  writeFileSync(
    path.join(bin, 'npm'),
    [
      '#!/bin/bash',
      'set -e',
      `if [ "$1" = config ]; then exec '${realNpm}' "$@"; fi`,
      `printf 'npm %s\\n' "$*" >> '${log}'`,
      // The install directory is --prefix's value, or the working directory; the flags go to the gate read.
      'prefix="$PWD"; fwd=()',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --prefix) prefix="$2"; fwd+=("$1" "$2"); shift ;;',
      '    --prefix=*) prefix="${1#--prefix=}"; fwd+=("$1") ;;',
      '    -*) fwd+=("$1") ;;',
      '  esac',
      '  shift',
      'done',
      `printf 'dir %s\\n' "$prefix" >> '${log}'`,
      `printf 'gate %s\\n' "$('${realNpm}' config get min-release-age "\${fwd[@]}")" >> '${log}'`,
      'mkdir -p "$prefix/node_modules/.bin" "$prefix/node_modules/renovate"',
      'echo "{}" > "$prefix/node_modules/renovate/package.json"',
      opts.re2 === false
        ? ':'
        : 'mkdir -p "$prefix/node_modules/re2" && echo "module.exports = class RE2 {};" > "$prefix/node_modules/re2/index.js"',
      'cat > "$prefix/node_modules/.bin/renovate-config-validator" <<STUB',
      '#!/bin/bash',
      `printf 'validator %s %s %s\\n' "$prefix" "\\$PWD" "\\$*" >> '${log}'`,
      `exit ${String(opts.validatorExit ?? 0)}`,
      'STUB',
      'chmod +x "$prefix/node_modules/.bin/renovate-config-validator"',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'npm'), 0o755);
  // A stub npx that fails loudly: the step must not reach it.
  writeFileSync(path.join(bin, 'npx'), '#!/bin/bash\necho "npx was called" >&2\nexit 97\n');
  chmodSync(path.join(bin, 'npx'), 0o755);
  const env: NodeJS.ProcessEnv = { ...cleanEnv, PATH: `${bin}:${process.env['PATH'] ?? ''}` };
  if (runnerTemp === undefined) delete env['RUNNER_TEMP'];
  else env['RUNNER_TEMP'] = runnerTemp;
  // Actions runs a `run:` block as `bash -e -o pipefail`.
  const res = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', stepRun], {
    cwd: DEVKIT_ROOT,
    encoding: 'utf-8',
    env,
  });
  const lines = readFileSync(log, 'utf-8').trim().split('\n');
  const field = (tag: string): string =>
    (lines.find((l) => l.startsWith(`${tag} `)) ?? '').slice(tag.length + 1);
  const [validatorDir = '', validatorCwd = '', ...validatorArgs] = field('validator').split(' ');
  return {
    status: res.status,
    stderr: res.stderr,
    npmArgs: field('npm').split(' ').filter(Boolean),
    installDir: field('dir'),
    installGate: field('gate'),
    validatorDir,
    validatorFiles: validatorArgs.filter(Boolean).map((a) => path.resolve(validatorCwd, a)),
  };
}

function freshRunnerTemp(name: string): string {
  const dir = path.join(scratch, name);
  mkdirSync(dir);
  return dir;
}

describe('devkit-ci Renovate validator install (gco-devkit#1231)', () => {
  it('installs renovate@<major> into a new directory under RUNNER_TEMP and runs the validator from it', () => {
    const runnerTemp = freshRunnerTemp('runner-temp');
    const r = runStep(runnerTemp);
    expect(r.stderr).not.toContain('npx was called');
    expect(r.status).toBe(0);
    expect(r.npmArgs[0]).toBe('install');
    expect(path.dirname(r.installDir)).toBe(runnerTemp);
    expect(r.npmArgs).toContain('--no-save');
    expect(r.npmArgs.some((a) => /^renovate@\d+$/.test(a))).toBe(true);
    expect(r.validatorDir).toBe(r.installDir);
    expect(r.validatorFiles).toEqual([
      path.join(DEVKIT_ROOT, 'configs/renovate/default.json'),
      path.join(DEVKIT_ROOT, 'renovate.json'),
    ]);
  });

  it('a second run on the same RUNNER_TEMP gets a new, empty directory, never the first one', () => {
    const runnerTemp = freshRunnerTemp('runner-temp-reused');
    const first = runStep(runnerTemp).validatorDir;
    const second = runStep(runnerTemp).validatorDir;
    expect(second).not.toBe(first);
    expect(readdirSync(runnerTemp)).toHaveLength(2);
  });

  it("the install honours the checkout's min-release-age, the npm half of the maturity gate", () => {
    const checkoutGate = execFileSync(realNpm, ['config', 'get', 'min-release-age'], {
      cwd: DEVKIT_ROOT,
      encoding: 'utf-8',
      env: cleanEnv,
    }).trim();
    // The checkout must declare a gate at all, or equality below would hold with none on either side.
    expect(checkoutGate).toMatch(/^[1-9]\d*$/);
    const r = runStep(freshRunnerTemp('runner-temp-gate'));
    expect(r.installGate).toBe(checkoutGate);
  });

  it('a failing validator fails the step', () => {
    const r = runStep(freshRunnerTemp('runner-temp-fail'), { validatorExit: 3 });
    expect(r.validatorDir).not.toBe('');
    expect(r.status).not.toBe(0);
  });

  it('fails when re2 does not load, rather than validate with JS RegExp', () => {
    const r = runStep(freshRunnerTemp('runner-temp-no-re2'), { re2: false });
    expect(r.status).not.toBe(0);
    expect(r.validatorDir).toBe('');
  });

  it('refuses to run with RUNNER_TEMP unset, before installing anything', () => {
    const r = runStep(undefined);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('RUNNER_TEMP');
    expect(r.npmArgs).toEqual([]);
  });
});
