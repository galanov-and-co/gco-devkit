/**
 * UNIT — the `validate-renovate-config` composite action (gco-devkit#1236).
 *
 * WHAT IS GUARDED. The action validates Renovate configs with `renovate-config-validator` from Renovate's own image,
 * pinned by digest, so nothing is installed or compiled (the npm install it replaced built re2 from source on every
 * fleet run and could stall on a node-gyp header fetch). It must:
 * - run the pinned image with no network, the workspace and the action read-only, and no runner variable passed in;
 * - prove RE2 is active (the canary's lookbehind is rejected) before it validates, and fail when it is not;
 * - fail a rejected config, a missing or out-of-workspace path, and a pull or a validation that outlives its limit;
 * - keep its image pin one Renovate moves after the preset's release-age gate (the custom manager in renovate.json
 *   captures tag and digest and looks them up on Docker Hub, which gives timestamps, within the page cap Docker Hub
 *   allows; no rule exempts the dep from the gate) and on the major production Renovate runs (`renovate-version` in
 *   devkit-renovate.yml), with the shared preset's manager moving every `renovate-version` in the same PR.
 *
 * HOW. `validate.sh` is EXECUTED with stand-ins on PATH: `docker` records its arguments and, for `docker run`, runs the
 * container's command on the host with `/action` mapped to the action directory and the workspace as the working
 * directory; `timeout` records its arguments and either runs the command or returns a chosen exit code;
 * `renovate-config-validator` rejects the canary while "RE2" is on and the files it is told to reject. So the cells
 * assert what the real script and `in-container.sh` do, without docker or the network. The real image is exercised by
 * devkit-ci's `renovate-config` job on every PR.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so the default config runs it on every PR.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/validate-renovate-config');
const VALIDATE_SH = path.join(ACTION_DIR, 'validate.sh');
const script = readFileSync(VALIDATE_SH, 'utf-8');

const IMAGE_LINE =
  /^IMAGE='(ghcr\.io\/renovatebot\/renovate):([0-9]+)\.([0-9]+)\.([0-9]+)@(sha256:[a-f0-9]{64})'$/m;
const pin = ((): { ref: string; name: string; version: string; major: string; digest: string } => {
  const m = IMAGE_LINE.exec(script);
  if (!m)
    throw new Error(
      "validate.sh has no IMAGE='ghcr.io/renovatebot/renovate:X.Y.Z@sha256:<digest>' line",
    );
  const [name = '', major = '', minor = '', patch = '', digest = ''] = m.slice(1);
  const version = `${major}.${minor}.${patch}`;
  return { ref: `${name}:${version}@${digest}`, name, version, major, digest };
})();

const PRESET = 'configs/renovate/default.json';

interface RenovateConfig {
  customManagers?: {
    managerFilePatterns?: string[];
    matchStrings: string[];
    datasourceTemplate?: string;
    versioningTemplate?: string;
    packageNameTemplate?: string;
    depNameTemplate?: string;
  }[];
  packageRules: {
    description?: string;
    matchManagers?: string[];
    matchDepNames?: string[];
    matchPackageNames?: string[];
    groupName?: string;
  }[];
}

const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(path.join(DEVKIT_ROOT, file), 'utf-8')) as T;

/** The `renovatebot/github-action` step of devkit-renovate.yml: production Renovate for this repository. */
const productionStep = ():
  { uses?: string; with?: Record<string, unknown>; env?: Record<string, unknown> } | undefined => {
  const workflow = parseYaml(
    readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/devkit-renovate.yml'), 'utf-8'),
  ) as {
    jobs: Record<
      string,
      { steps?: { uses?: string; with?: Record<string, unknown>; env?: Record<string, unknown> }[] }
    >;
  };
  return Object.values(workflow.jobs)
    .flatMap((j) => j.steps ?? [])
    .find((s) => s.uses?.startsWith('renovatebot/github-action@'));
};

const limit = (name: string): number => {
  const m = new RegExp(`^${name}=([0-9]+)$`, 'm').exec(script);
  if (!m) throw new Error(`validate.sh sets no ${name}`);
  return Number(m[1]);
};

/** The stand-ins. Each appends one line per call to $STUB_LOG: its name, then its arguments, separated by \x1f. */
const STUB_DOCKER = String.raw`#!/usr/bin/env bash
printf 'docker' >>"$STUB_LOG"; printf '\x1f%s' "$@" >>"$STUB_LOG"; printf '\n' >>"$STUB_LOG"
case "$1" in
  image) [ "$STUB_HAVE_IMAGE" = 1 ] ;;
  pull) exit "${'$'}{STUB_PULL_EXIT:-0}" ;;
  run)
    shift
    action='' workspace='' workdir=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --volume)
          case "$2" in
            *:/action:ro) action="${'$'}{2%:/action:ro}" ;;
            *:/workspace:ro) workspace="${'$'}{2%:/workspace:ro}" ;;
          esac
          shift 2 ;;
        --workdir) workdir="$2"; shift 2 ;;
        --rm) shift ;;
        --pull | --network | --cap-drop | --security-opt) shift 2 ;;
        -*) echo "stub docker: unexpected run option $1" >&2; exit 125 ;;
        *) break ;;
      esac
    done
    [ "$1" = "$STUB_IMAGE" ] || { echo "stub docker: ran $1, not the pinned image" >&2; exit 125; }
    shift
    [ "$workdir" = /workspace ] && [ -n "$workspace" ] && [ -n "$action" ] || { echo "stub docker: mounts or workdir missing" >&2; exit 125; }
    args=()
    for a in "$@"; do args+=("${'$'}{a/#\/action/$action}"); done
    [ -z "$STUB_RUN_EXIT" ] || exit "$STUB_RUN_EXIT"
    cd "$workspace" && exec "${'$'}{args[@]}"
    ;;
  *) echo "stub docker: unexpected $1" >&2; exit 125 ;;
esac
`;

const STUB_TIMEOUT = String.raw`#!/usr/bin/env bash
printf 'timeout' >>"$STUB_LOG"; printf '\x1f%s' "$@" >>"$STUB_LOG"; printf '\n' >>"$STUB_LOG"
[ "$1" = --kill-after=10 ] || { echo "stub timeout: no --kill-after=10" >&2; exit 125; }
limit="$2"; shift 2
case " $STUB_TIMEOUT_EXPIRE " in *" $limit "*) exit "${'$'}{STUB_TIMEOUT_STATUS:-124}" ;; esac
exec "$@"
`;

const STUB_VALIDATOR = String.raw`#!/usr/bin/env bash
printf 'renovate-config-validator' >>"$STUB_LOG"; printf '\x1f%s' "$@" >>"$STUB_LOG"; printf '\n' >>"$STUB_LOG"
for a in "$@"; do
  case "$a" in
    */re2-canary.json)
      if [ "$STUB_RE2" = on ]; then echo 'ERROR: Invalid regExp for customManagers'; exit 1; fi
      if [ "$STUB_RE2" = unreadable ]; then echo 'ERROR: Invalid configuration option: customManagers[0].x'; exit 1; fi
      echo ' INFO: Config validated successfully'; exit 0 ;;
  esac
done
for a in "$@"; do
  case " $STUB_REJECT " in *" $a "*) echo "ERROR: Found errors in configuration ($a)"; exit 1 ;; esac
done
echo ' INFO: Config validated successfully'
`;

let scratch = '';
let bin = '';
let workspace = '';

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'renovate-validator-action-'));
  bin = path.join(scratch, 'bin');
  workspace = path.join(scratch, 'workspace');
  mkdirSync(bin);
  mkdirSync(path.join(workspace, 'configs'), { recursive: true });
  writeFileSync(path.join(workspace, 'renovate.json'), '{}\n');
  writeFileSync(path.join(workspace, 'configs/preset.json'), '{}\n');
  for (const [name, body] of [
    ['docker', STUB_DOCKER],
    ['timeout', STUB_TIMEOUT],
    ['renovate-config-validator', STUB_VALIDATOR],
  ] as const) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

interface RunOptions {
  files?: string;
  strict?: string;
  haveImage?: boolean;
  re2?: 'on' | 'off' | 'unreadable';
  reject?: string[];
  pullExit?: number;
  expire?: number[];
  expireStatus?: number;
  runExit?: number;
  expectMajor?: string;
}

interface Run {
  status: number | null;
  out: string;
  calls: { tool: string; args: string[] }[];
}

const run = (opts: RunOptions = {}): Run => {
  const log = path.join(scratch, `calls-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(log, '');
  const r = spawnSync('bash', [VALIDATE_SH], {
    encoding: 'utf-8',
    timeout: 30_000,
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      GITHUB_WORKSPACE: workspace,
      GITHUB_ACTION_PATH: ACTION_DIR,
      FILES: opts.files ?? 'configs/preset.json renovate.json',
      STRICT: opts.strict ?? 'false',
      EXPECT_MAJOR: opts.expectMajor ?? '',
      STUB_LOG: log,
      STUB_IMAGE: pin.ref,
      STUB_HAVE_IMAGE: opts.haveImage === false ? '0' : '1',
      STUB_RE2: opts.re2 ?? 'on',
      STUB_REJECT: (opts.reject ?? []).join(' '),
      STUB_PULL_EXIT: String(opts.pullExit ?? 0),
      STUB_TIMEOUT_EXPIRE: (opts.expire ?? []).join(' '),
      STUB_TIMEOUT_STATUS: String(opts.expireStatus ?? 124),
      STUB_RUN_EXIT: opts.runExit === undefined ? '' : String(opts.runExit),
    },
  });
  const calls = readFileSync(log, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [tool = '', ...args] = line.split('\x1f');
      return { tool, args };
    });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
};

const validations = (r: Run): string[][] =>
  r.calls.filter((c) => c.tool === 'renovate-config-validator').map((c) => c.args);

describe('validate-renovate-config: the image and its pin', () => {
  it('pins the Renovate image by tag and digest, on the major production Renovate runs', () => {
    expect(String(productionStep()?.with?.['renovate-version'])).toBe(pin.major);
  });

  it("renovate.json's custom manager captures the pin, looks it up on Docker Hub, and no rule lifts the age gate", () => {
    const config = readJson<RenovateConfig>('renovate.json');
    const rel = path.relative(DEVKIT_ROOT, VALIDATE_SH);
    const managers = (config.customManagers ?? []).filter((m) =>
      (m.managerFilePatterns ?? []).some((p) => new RegExp(p.slice(1, -1)).test(rel)),
    );
    expect(managers).toHaveLength(1);
    const manager = managers[0]!;
    expect(manager.datasourceTemplate).toBe('docker');
    expect(manager.versioningTemplate).toBe('docker');
    // Docker Hub carries the release timestamps GHCR does not give, so the preset's 7-day gate can apply.
    expect(manager.packageNameTemplate).toBe('docker.io/renovate/renovate');
    const captured = manager.matchStrings
      .map((s) => new RegExp(s).exec(script)?.groups)
      .filter(Boolean);
    expect(captured).toEqual([
      { depName: pin.name, currentValue: pin.version, currentDigest: pin.digest },
    ]);
    // Docker Hub answers 403 on page 11 of this image's tags; Renovate keeps the 10 pages it fetched before then.
    const renovateEnv = productionStep()?.env ?? {};
    expect(renovateEnv['RENOVATE_DOCKER_MAX_PAGES']).toBe('10');
    // No exemption: neither repository's rules nor the preset's touch the gate for this dep.
    for (const file of ['renovate.json', PRESET]) {
      for (const rule of readJson<RenovateConfig>(file).packageRules) {
        const names = [...(rule.matchDepNames ?? []), ...(rule.matchPackageNames ?? [])];
        const reaches = names.some((n) =>
          n.endsWith('**')
            ? [pin.name, 'docker.io/renovate/renovate', 'renovate'].some((d) =>
                d.startsWith(n.slice(0, -2)),
              )
            : [pin.name, 'docker.io/renovate/renovate', 'renovate'].includes(n),
        );
        if (!reaches) continue;
        expect(rule, `${file}: ${rule.description ?? ''}`).not.toHaveProperty('minimumReleaseAge');
        expect(rule, `${file}: ${rule.description ?? ''}`).not.toHaveProperty(
          'minimumReleaseAgeBehaviour',
        );
      }
    }
  });

  it("the preset's manager moves every renovate-version, after the gate, in one PR with the image pin", () => {
    const preset = readJson<RenovateConfig>(PRESET);
    const managers = (preset.customManagers ?? []).filter((m) =>
      m.matchStrings.some((s) => s.startsWith('renovate-version')),
    );
    expect(managers).toHaveLength(1);
    const manager = managers[0]!;
    // npm, not docker: the npm package carries a timestamp per release, while the image's major tag is re-pushed
    // with every release and never clears the gate.
    expect(manager).toMatchObject({
      datasourceTemplate: 'npm',
      depNameTemplate: 'renovate',
      versioningTemplate: 'npm',
    });
    const watched = (file: string): boolean =>
      (manager.managerFilePatterns ?? []).some((p) => new RegExp(p.slice(1, -1)).test(file));
    const capture = (text: string): string[] =>
      manager.matchStrings.flatMap((s) =>
        [...text.matchAll(new RegExp(s, 'g'))].map((m) => m.groups?.['currentValue'] ?? ''),
      );
    for (const file of [
      '.github/workflows/devkit-renovate.yml',
      'tools/create-gco-app/templates/.github/workflows/common/renovate.yml',
    ]) {
      expect(watched(file), file).toBe(true);
      expect(capture(readFileSync(path.join(DEVKIT_ROOT, file), 'utf-8')), file).toEqual([
        pin.major,
      ]);
    }
    // A scaffold's and gco-infra's workflow, which quotes with single quotes.
    expect(watched('.github/workflows/renovate.yml')).toBe(true);
    expect(capture("          renovate-version: '43'\n")).toEqual(['43']);
    // gco-devkit groups the two deps, so a major moves the pin and every renovate-version in one green PR.
    const group = readJson<RenovateConfig>('renovate.json').packageRules.find(
      (r) => r.matchDepNames?.includes(pin.name) && r.matchDepNames.includes('renovate'),
    );
    expect(group?.groupName).toBeTruthy();
    expect(group?.matchManagers).toEqual(['custom.regex']);
  });

  it('runs the pinned image with no network, read-only mounts, no runner variables and the pinned limits', () => {
    // The limits are pinned: a new value needs a new measurement, and devkit-ci's timeout-minutes is derived from them.
    expect(limit('PULL_LIMIT_S')).toBe(180);
    expect(limit('RUN_LIMIT_S')).toBe(90);
    const r = run();
    expect(r.status, r.out).toBe(0);
    const dockerRun = r.calls.find((c) => c.tool === 'docker' && c.args[0] === 'run')?.args ?? [];
    expect(dockerRun.slice(0, dockerRun.indexOf(pin.ref) + 1)).toEqual([
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--volume',
      `${workspace}:/workspace:ro`,
      '--workdir',
      '/workspace',
      '--volume',
      `${ACTION_DIR}:/action:ro`,
      pin.ref,
    ]);
    expect(dockerRun.slice(dockerRun.indexOf(pin.ref) + 1, dockerRun.indexOf(pin.ref) + 7)).toEqual(
      [
        'timeout',
        '--kill-after=10',
        '90',
        'bash',
        '/action/in-container.sh',
        '/action/re2-canary.json',
      ],
    );
  });
});

describe('validate-renovate-config: what it runs and when it fails', () => {
  it('proves RE2 with the canary, then validates exactly the named files', () => {
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(validations(r)).toEqual([
      [`${ACTION_DIR}/re2-canary.json`],
      ['configs/preset.json', 'renovate.json'],
    ]);
    expect(r.out).toContain('RE2 is active');
  });

  it('fails without validating when the canary passes, that is when RE2 is not active', () => {
    const r = run({ re2: 'off' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('the RE2 canary was not rejected');
    expect(validations(r)).toHaveLength(1);
  });

  it('fails without validating when the canary is rejected for any reason but its regular expression', () => {
    const r = run({ re2: 'unreadable' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('the RE2 canary was not rejected for its lookbehind (exit 1)');
    expect(validations(r)).toHaveLength(1);
  });

  it('the canary is valid JavaScript RegExp and invalid RE2: a lookbehind in a custom manager', () => {
    const canary = JSON.parse(readFileSync(path.join(ACTION_DIR, 're2-canary.json'), 'utf-8')) as {
      customManagers: { matchStrings: string[] }[];
    };
    const pattern = canary.customManagers[0]?.matchStrings[0] ?? '';
    expect(pattern).toMatch(/\(\?<[=!]/);
    expect(new RegExp(pattern).exec('version: 1.2.3')?.groups?.['currentValue']).toBe('1.2.3');
  });

  it('fails the step when the validator rejects a config', () => {
    const r = run({ reject: ['renovate.json'] });
    expect(r.status).toBe(1);
    expect(r.out).toContain('::error title=Renovate validator::renovate-config-validator rejected');
  });

  it('passes --strict only when strict is true, and refuses any other value', () => {
    expect(validations(run({ strict: 'true' }))[1]).toEqual([
      '--strict',
      'configs/preset.json',
      'renovate.json',
    ]);
    expect(validations(run({ strict: 'false' }))[1]).toEqual([
      'configs/preset.json',
      'renovate.json',
    ]);
    const bad = run({ strict: 'yes' });
    expect(bad.status).toBe(1);
    expect(bad.out).toContain("strict must be true or false, not 'yes'");
  });

  it('refuses a missing file, an absolute path and a path out of the workspace, before docker runs', () => {
    for (const [files, message] of [
      ['nope.json', 'no such file in the workspace'],
      ['/etc/passwd', 'name a path inside the workspace'],
      ['../renovate.json', 'name a path inside the workspace'],
      ['configs/../../renovate.json', 'name a path inside the workspace'],
      ['', 'files names no config file'],
    ]) {
      const r = run({ files });
      expect(r.status, files).toBe(1);
      expect(r.out, files).toContain(message);
      expect(
        r.calls.filter((c) => c.tool === 'docker'),
        files,
      ).toEqual([]);
    }
  });

  it('pulls only when the host lacks the image, under the pull limit, and fails a pull that outlives it', () => {
    expect(run().calls.some((c) => c.tool === 'docker' && c.args[0] === 'pull')).toBe(false);
    const cold = run({ haveImage: false });
    expect(cold.status, cold.out).toBe(0);
    const pullAt = cold.calls.findIndex((c) => c.tool === 'docker' && c.args[0] === 'pull');
    expect(cold.calls[pullAt]?.args).toEqual(['pull', '--quiet', pin.ref]);
    expect(cold.calls[pullAt - 1]).toEqual({
      tool: 'timeout',
      args: ['--kill-after=10', '180', 'docker', 'pull', '--quiet', pin.ref],
    });
    const stalled = run({ haveImage: false, expire: [180] });
    expect(stalled.status).toBe(1);
    expect(stalled.out).toContain(`pulling ${pin.ref} failed or did not finish in 180 s`);
    expect(stalled.calls.some((c) => c.tool === 'docker' && c.args[0] === 'run')).toBe(false);
  });

  it("fails before docker runs when the caller's production major differs from the image's", () => {
    expect(run({ expectMajor: pin.major }).status).toBe(0);
    const r = run({ expectMajor: String(Number(pin.major) + 1) });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      `validates with Renovate ${pin.major}, and the caller runs Renovate ${Number(pin.major) + 1}`,
    );
    expect(r.calls.filter((c) => c.tool === 'docker')).toEqual([]);
  });

  it('fails a validation that outlives its limit, or its kill grace, and says so', () => {
    for (const expireStatus of [124, 137]) {
      const r = run({ expire: [90], expireStatus });
      expect(r.status, String(expireStatus)).toBe(1);
      expect(r.out, String(expireStatus)).toContain('the validator did not finish in 90 s');
    }
  });

  it('names docker, not the config, when the container cannot run the validator', () => {
    for (const runExit of [125, 126, 127]) {
      const r = run({ runExit });
      expect(r.status, String(runExit)).toBe(1);
      expect(r.out, String(runExit)).toContain(
        `docker could not run the validator in ${pin.ref} (exit ${runExit})`,
      );
      expect(r.out, String(runExit)).not.toContain('rejected');
    }
  });
});

describe('validate-renovate-config: wiring', () => {
  it("action.yml runs validate.sh with the inputs, and devkit-ci's renovate-config job runs the action on both configs", () => {
    const action = parseYaml(readFileSync(path.join(ACTION_DIR, 'action.yml'), 'utf-8')) as {
      runs: {
        using: string;
        steps: { shell?: string; run?: string; env?: Record<string, string> }[];
      };
    };
    expect(action.runs.using).toBe('composite');
    expect(action.runs.steps).toHaveLength(1);
    expect(action.runs.steps[0]).toMatchObject({
      shell: 'bash',
      run: 'bash "$GITHUB_ACTION_PATH/validate.sh"',
      env: {
        FILES: '${{ inputs.files }}',
        STRICT: '${{ inputs.strict }}',
        EXPECT_MAJOR: '${{ inputs.renovate-major }}',
      },
    });
    const ci = parseYaml(
      readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/devkit-ci.yml'), 'utf-8'),
    ) as {
      jobs: Record<
        string,
        { 'timeout-minutes'?: number; steps?: { uses?: string; with?: Record<string, unknown> }[] }
      >;
    };
    const job = ci.jobs['renovate-config'] ?? {};
    const step = job.steps?.find((s) => s.uses === './.github/actions/validate-renovate-config');
    // The workspace is mounted into the container, so the checkout leaves no token in .git/config.
    const checkout = job.steps?.find((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(String(step?.with?.['files']).split(/\s+/)).toEqual([
      'configs/renovate/default.json',
      'renovate.json',
    ]);
    // The job must outlast a pull and a validation that both run to their limits and their 10 s kill grace, plus a
    // minute for setup and checkout (8 s measured), so the action, not the job limit, names what stalled.
    expect((job['timeout-minutes'] ?? 0) * 60).toBeGreaterThanOrEqual(
      limit('PULL_LIMIT_S') + 10 + limit('RUN_LIMIT_S') + 10 + 60,
    );
  });
});
