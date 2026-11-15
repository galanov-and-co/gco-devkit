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
 * `min-release-age`, `min-release-age-exclude`, `before` and `allow-scripts` with the install's own working
 * directory and flags. That reads the config the install would honour, without the network: a `--prefix`
 * install reads `<prefix>/.npmrc`, not the checkout's. It also records the `npm_config_*` variables that name
 * a gate key, because `npm_config_before=null` turns the gate off and still reads back as null. The stub
 * refuses to write anywhere outside this suite's scratch directory.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const step = ((): { run: string; shell?: string } => {
  const doc = parseYaml(
    readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/devkit-ci.yml'), 'utf-8'),
  ) as { jobs: Record<string, { steps?: { name?: string; run?: string; shell?: string }[] }> };
  const found = doc.jobs['renovate-config']?.steps?.find(
    (s) => s.name === 'Validate the Renovate configs',
  );
  return { run: found?.run ?? '', shell: found?.shell };
})();

/**
 * The shell Actions runs the step under. With no `shell:` on a Linux runner it is `bash -e {0}`: errexit, no
 * pipefail (job 132625419072 logs `shell: /usr/bin/bash -e {0}`). A step that sets `shell:` must be mapped here.
 */
const shellArgs = ((): string[] => {
  if (step.shell === undefined) return ['-e'];
  throw new Error(`the step sets shell: ${step.shell}; give the harness that shell's flags`);
})();

/** The `npm_config_*` names npm maps to a key of the maturity gate (any case, `_` or `-`). */
const GATE_ENV_NAMES =
  'console.log(Object.keys(process.env).filter((k) => /^npm_config_(before|min[-_]release[-_]age([-_]exclude)?)$/i.test(k)).join(" "))';

const checkoutNpmrc = readFileSync(path.join(DEVKIT_ROOT, '.npmrc'), 'utf-8');
/** The checkout's `.npmrc` with its `min-release-age` line replaced, or removed when `line` is empty. */
const npmrcWithGate = (line: string): string => {
  expect(checkoutNpmrc).toMatch(/^min-release-age=.*$/m);
  return checkoutNpmrc.replace(/^min-release-age=.*\n?/m, line ? `${line}\n` : '');
};

let scratch = '';
let realNpm = '';
let realNpmVersion = '';
/** The environment every npm here runs in: no inherited npm config, and a HOME of its own. */
let cleanEnv: NodeJS.ProcessEnv = {};
beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'gco-renovate-validator-')));
  realNpm = execFileSync('bash', ['-c', 'command -v npm'], { encoding: 'utf-8' }).trim();
  const home = path.join(scratch, 'home');
  mkdirSync(home);
  // A package manager running this suite exports its own config as npm_config_*, which npm would read
  // above every .npmrc; drop it so only the files decide.
  cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.toLowerCase().startsWith('npm_config_')),
  );
  cleanEnv['HOME'] = home;
  realNpmVersion = execFileSync(realNpm, ['--version'], {
    encoding: 'utf-8',
    env: cleanEnv,
  }).trim();
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

interface StepResult {
  status: number | null;
  stdout: string;
  stderr: string;
  npmArgs: string[];
  /** The directory npm installed into: `--prefix`, or its working directory without one. */
  installDir: string;
  /** `min-release-age` as the real npm resolves it in the install's own context. */
  installGate: string;
  /** `min-release-age-exclude` as the real npm resolves it in the install's own context. */
  installExclude: string;
  /** `before` as the real npm resolves it in the install's own context. */
  installBefore: string;
  /** The `npm_config_*` variables naming a gate key that the install saw, space-separated. */
  installGateEnv: string;
  /** `allow-scripts` as the real npm resolves it in the install's own context. */
  installAllowScripts: string;
  validatorDir: string;
  /** `RENOVATE_X_IGNORE_RE2` as the validator saw it, or `<unset>`. */
  validatorIgnoreRe2: string;
  /** The validator's arguments, resolved against its working directory. */
  validatorFiles: string[];
}

interface StepOptions {
  /**
   * What the install leaves in `node_modules/re2`: a module that loads; the real failure when re2's install
   * script was blocked or failed (the package is there, its `build/Release/re2.node` is not); or nothing.
   */
  re2?: 'loads' | 'binding-missing' | 'absent';
  validatorExit?: number;
  /** Variables set for the step after the clean environment, as a job `env:` or the runner would. */
  env?: Record<string, string>;
  /** Run in a scratch checkout holding this `.npmrc`, instead of the repository root. */
  npmrc?: string;
  /** What `npm --version` answers; the real npm's version by default. */
  npmVersion?: string;
}

let runs = 0;

/** The error the step gives when the environment names a gate key. */
const ENV = 'the environment sets';

/**
 * Runs the step with a stub `npm` that records its arguments and lays out a validator that records its own.
 */
function runStep(runnerTemp: string | undefined, opts: StepOptions = {}): StepResult {
  runs += 1;
  let cwd = DEVKIT_ROOT;
  if (opts.npmrc !== undefined) {
    cwd = path.join(scratch, `checkout-${String(runs)}`);
    mkdirSync(cwd);
    writeFileSync(path.join(cwd, '.npmrc'), opts.npmrc);
  }
  const re2 = opts.re2 ?? 'loads';
  const re2Module = {
    loads: 'module.exports = class RE2 { exec() { return null; } };',
    'binding-missing':
      "const e = new Error(\"Cannot find module './build/Release/re2.node'\"); e.code = 'MODULE_NOT_FOUND'; throw e;",
    absent: '',
  }[re2];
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
      `if [ "$1" = --version ] || [ "$1" = -v ]; then echo '${opts.npmVersion ?? realNpmVersion}'; exit 0; fi`,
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
      `printf 'exclude %s\\n' "$('${realNpm}' config get min-release-age-exclude "\${fwd[@]}")" >> '${log}'`,
      `printf 'before %s\\n' "$('${realNpm}' config get before "\${fwd[@]}")" >> '${log}'`,
      `printf 'gateenv %s\\n' "$(node -e '${GATE_ENV_NAMES}')" >> '${log}'`,
      `printf 'allow %s\\n' "$('${realNpm}' config get allow-scripts "\${fwd[@]}")" >> '${log}'`,
      // Never write outside the scratch directory: a step that installs without --prefix would otherwise
      // lay this fake tree into the developer's checkout.
      'real="$(cd "$prefix" && pwd -P)"',
      `case "$real/" in '${scratch}'/*) ;; *) echo "stub npm: refusing to write outside the scratch directory: $real" >&2; exit 98 ;; esac`,
      'mkdir -p "$prefix/node_modules/.bin" "$prefix/node_modules/renovate"',
      'echo "{}" > "$prefix/node_modules/renovate/package.json"',
      re2Module
        ? `mkdir -p "$prefix/node_modules/re2" && cat > "$prefix/node_modules/re2/index.js" <<'RE2'\n${re2Module}\nRE2`
        : ':',
      'cat > "$prefix/node_modules/.bin/renovate-config-validator" <<STUB',
      '#!/bin/bash',
      `printf 'validator %s %s %s\\n' "$prefix" "\\$PWD" "\\$*" >> '${log}'`,
      `printf 'ignore-re2 %s\\n' "\\\${RENOVATE_X_IGNORE_RE2-<unset>}" >> '${log}'`,
      `exit ${String(opts.validatorExit ?? 0)}`,
      'STUB',
      'chmod +x "$prefix/node_modules/.bin/renovate-config-validator"',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'npm'), 0o755);
  // A stub npx that fails loudly: the step must not reach it.
  writeFileSync(path.join(bin, 'npx'), '#!/bin/bash\necho "npx was called" >&2\nexit 97\n');
  chmodSync(path.join(bin, 'npx'), 0o755);
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv,
    ...opts.env,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
  };
  if (runnerTemp === undefined) delete env['RUNNER_TEMP'];
  else env['RUNNER_TEMP'] = runnerTemp;
  // Actions writes the `run:` block to a file and runs it as `bash -e {0}`; so does this.
  const script = path.join(scratch, 'step.sh');
  writeFileSync(script, step.run);
  const res = spawnSync('bash', [...shellArgs, script], { cwd, encoding: 'utf-8', env });
  const lines = readFileSync(log, 'utf-8').trim().split('\n');
  const field = (tag: string): string =>
    (lines.find((l) => l.startsWith(`${tag} `)) ?? '').slice(tag.length + 1);
  const [validatorDir = '', validatorCwd = '', ...validatorArgs] = field('validator').split(' ');
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    npmArgs: field('npm').split(' ').filter(Boolean),
    installDir: field('dir'),
    installGate: field('gate'),
    installExclude: field('exclude'),
    installBefore: field('before'),
    installGateEnv: field('gateenv'),
    installAllowScripts: field('allow'),
    validatorDir,
    validatorIgnoreRe2: field('ignore-re2'),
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
    expect(r.stderr).not.toContain('stub npm: refusing');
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
    const checkout = (key: string): string =>
      execFileSync(realNpm, ['config', 'get', key], {
        cwd: DEVKIT_ROOT,
        encoding: 'utf-8',
        env: cleanEnv,
      }).trim();
    const checkoutGate = checkout('min-release-age');
    const checkoutExclude = checkout('min-release-age-exclude');
    // The checkout must declare a gate at all, or equality below would hold with none on either side.
    expect(checkoutGate).toMatch(/^[1-9]\d*$/);
    expect(checkoutExclude).toBe(/^min-release-age-exclude=(.+)$/m.exec(checkoutNpmrc)?.[1]);
    const r = runStep(freshRunnerTemp('runner-temp-gate'));
    expect(r.installGate).toBe(checkoutGate);
    expect(r.installExclude).toBe(checkoutExclude);
    expect(r.installBefore).toBe('null');
    // No gate key reaches the install from its environment, and its command line carries only the flags the
    // step passes. Either source ranks above the copied .npmrc, and `before=null` from either reads back as the
    // default; an allowlist also catches `--no-before` and npm 11's abbreviation `--befor=null`.
    expect(r.installGateEnv).toBe('');
    const installFlags = ['--prefix', '--no-save', '--no-package-lock', '--no-audit', '--no-fund'];
    expect(r.npmArgs.filter((a) => a.startsWith('-') && !installFlags.includes(a))).toEqual([]);
  });

  // Each case runs the step for real against the real npm's config; none may reach the install.
  const now = new Date().toISOString();
  it.each([
    [
      'min-release-age=0 in the checkout',
      { npmrc: npmrcWithGate('min-release-age=0') },
      'no positive',
    ],
    [
      'an empty min-release-age in the checkout',
      { npmrc: npmrcWithGate('min-release-age=') },
      'no positive',
    ],
    ['no min-release-age in the checkout (null)', { npmrc: npmrcWithGate('') }, 'no positive'],
    [
      'before=null in the checkout',
      { npmrc: `${checkoutNpmrc}before=null\n` },
      '.npmrc sets before',
    ],
    [
      'npm_config_min_release_age=0 in the environment',
      { env: { npm_config_min_release_age: '0' } },
      ENV,
    ],
    [
      'npm_config_min_release_age=1 in the environment',
      { env: { npm_config_min_release_age: '1' } },
      ENV,
    ],
    ['npm_config_before=<now> in the environment', { env: { npm_config_before: now } }, ENV],
    ['NPM_CONFIG_BEFORE=<now> in the environment', { env: { NPM_CONFIG_BEFORE: now } }, ENV],
    ['npm_config_before=null in the environment', { env: { npm_config_before: 'null' } }, ENV],
    [
      'npm_config_min_release_age_exclude=* in the environment',
      { env: { npm_config_min_release_age_exclude: '*' } },
      ENV,
    ],
    [
      'npm_config_min-release-age-exclude=* in the environment',
      { env: { 'npm_config_min-release-age-exclude': '*' } },
      ENV,
    ],
  ] satisfies [string, StepOptions, string][])(
    'fails before installing with %s',
    (_name, opts, error) => {
      const r = runStep(freshRunnerTemp(`runner-temp-gate-off-${String(runs)}`), opts);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain(`::error title=Renovate validator::${error}`);
      expect(r.npmArgs).toEqual([]);
    },
  );

  it('fails before installing under an npm that does not define min-release-age (before 11.10.0)', () => {
    const r = runStep(freshRunnerTemp('runner-temp-old-npm'), { npmVersion: '11.9.0' });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('npm 11.9.0 predates min-release-age');
    expect(r.npmArgs).toEqual([]);
    // The boundary itself passes.
    expect(
      runStep(freshRunnerTemp('runner-temp-npm-11.10.0'), { npmVersion: '11.10.0' }).status,
    ).toBe(0);
  });

  it("allows re2's install script in the install context, which npm 12 otherwise blocks", () => {
    const r = runStep(freshRunnerTemp('runner-temp-allow-scripts'));
    expect(r.installAllowScripts.split(/[\s,]+/)).toContain('re2');
  });

  it('a failing validator fails the step', () => {
    const r = runStep(freshRunnerTemp('runner-temp-fail'), { validatorExit: 3 });
    expect(r.validatorDir).not.toBe('');
    expect(r.status).not.toBe(0);
  });

  it.each(['binding-missing', 'absent'] as const)(
    'fails when re2 does not load (%s), rather than validate with JS RegExp',
    (re2) => {
      const r = runStep(freshRunnerTemp(`runner-temp-re2-${re2}`), { re2 });
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain(
        "::error title=Renovate validator::re2's native binding did not load",
      );
      expect(r.validatorDir).toBe('');
    },
  );

  it('runs the validator with RENOVATE_X_IGNORE_RE2 unset, so renovate cannot skip RE2', () => {
    const r = runStep(freshRunnerTemp('runner-temp-ignore-re2'), {
      env: { RENOVATE_X_IGNORE_RE2: 'true' },
    });
    expect(r.status).toBe(0);
    expect(r.validatorIgnoreRe2).toBe('<unset>');
  });

  it('refuses to run with RUNNER_TEMP unset, before installing anything', () => {
    const r = runStep(undefined);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('RUNNER_TEMP');
    expect(r.npmArgs).toEqual([]);
  });
});
