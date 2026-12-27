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
 *   allows; no rule exempts the dep from the gate) and on the exact version the scaffold's Renovate runs
 *   (`renovate-version` in create-gco-app's template renovate.yml, never major-only), with the shared preset's manager
 *   moving every `renovate-version` in the same PR. gco-devkit's own Renovate runs from gco-portfolio, outside this
 *   repository.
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
const TEMPLATE_RENOVATE_JSON = 'tools/create-gco-app/templates/root/renovate.json';
const TEMPLATE_RENOVATE_CONFIG_WORKFLOW =
  'tools/create-gco-app/templates/.github/workflows/common/renovate-config.yml';
/** The scaffold's Renovate workflow: the `renovate-version` every scaffolded repository runs in production. */
const TEMPLATE_RENOVATE_WORKFLOW =
  'tools/create-gco-app/templates/.github/workflows/common/renovate.yml';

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
    matchUpdateTypes?: string[];
    groupName?: string;
    dependencyDashboardApproval?: boolean;
    prBodyNotes?: string[];
  }[];
}

const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(path.join(DEVKIT_ROOT, file), 'utf-8')) as T;

/** The three configs that decide what reaches the image pin and `renovate-version`: the preset, gco-devkit's own
 * renovate.json and the one every scaffold ships. */
const RENOVATE_CONFIGS = [
  'configs/renovate/default.json',
  'renovate.json',
  'tools/create-gco-app/templates/root/renovate.json',
] as const;

interface KeyHit {
  file: string;
  key: string;
  value: unknown;
  matchers: Record<string, unknown>;
}

/** Every place one of `keys` is set in the three configs, at any depth, with the `match*`/`exclude*` matchers of the
 * object that sets it. A new entry anywhere (a top-level key, a rule matched by manager, datasource, file or update
 * type, an `extends`-free nested object) shows up here. */
const findKeys = (keys: readonly string[]): KeyHit[] => {
  const found: KeyHit[] = [];
  const walk = (file: string, node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(file, item);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const entries = Object.entries(node as Record<string, unknown>);
    const matchers = Object.fromEntries(entries.filter(([k]) => /^(match|exclude)/.test(k)));
    for (const [key, value] of entries) {
      if (keys.includes(key)) found.push({ file, key, value, matchers });
      walk(file, value);
    }
  };
  for (const file of RENOVATE_CONFIGS) walk(file, readJson<unknown>(file));
  return found;
};

/** Every `renovatebot/github-action` step of the scaffold's renovate.yml: production Renovate for every scaffolded
 * repository. */
const productionSteps = (): {
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}[] => {
  const workflow = parseYaml(
    readFileSync(path.join(DEVKIT_ROOT, TEMPLATE_RENOVATE_WORKFLOW), 'utf-8'),
  ) as {
    jobs: Record<
      string,
      { steps?: { uses?: string; with?: Record<string, unknown>; env?: Record<string, unknown> }[] }
    >;
  };
  return Object.values(workflow.jobs)
    .flatMap((j) => j.steps ?? [])
    .filter((s) => s.uses?.startsWith('renovatebot/github-action@'));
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
# Like the real validator: without --no-global it reads every file as global config, where dockerMaxPages is valid.
global=1
if [ "$1" = --no-global ]; then global=0; shift; fi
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
  if [ "$global" = 0 ] && [ -f "$a" ] && grep -q '"dockerMaxPages"' "$a"; then
    echo "ERROR: The \"dockerMaxPages\" option is a global option reserved only for Renovate's global configuration"; exit 1
  fi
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
  writeFileSync(path.join(workspace, 'global-only.json'), '{ "dockerMaxPages": 10 }\n');
  mkdirSync(path.join(workspace, 'wf'));
  const step = (value: string): string =>
    `      - uses: renovatebot/github-action@v46\n        with:\n          # renovate-version: "1" in a comment is not read\n          renovate-version: ${value}\n`;
  writeFileSync(path.join(workspace, 'wf/current.yml'), step(`"${pin.version}"`));
  writeFileSync(path.join(workspace, 'wf/minor.yml'), step(`${pin.major}.0.0`));
  writeFileSync(path.join(workspace, 'wf/next.yml'), step(`'${Number(pin.major) + 1}.0.0'`));
  writeFileSync(path.join(workspace, 'wf/prev.yml'), step(`"${Number(pin.major) - 1}.0.0"`));
  writeFileSync(
    path.join(workspace, 'wf/comment.yml'),
    step(`"${pin.version}" # the production version`),
  );
  writeFileSync(path.join(workspace, 'wf/none.yml'), 'jobs: {}\n');
  writeFileSync(path.join(workspace, 'wf/two.yml'), step('"43.1.2"') + step('"43.2.0"'));
  writeFileSync(path.join(workspace, 'wf/floating.yml'), step(`"${pin.major}"`));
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
  renovateWorkflow?: string;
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
      // The removed renovate-major input's variable, set on the runner: it must change nothing.
      EXPECT_MAJOR: String(Number(pin.major) + 7),
      RENOVATE_WORKFLOW: opts.renovateWorkflow ?? '',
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
  it('pins the Renovate image by tag and digest, on the exact version production Renovate runs', () => {
    // Exact, never major-only: `"43"` runs the newest 43.x the day it ships, past the 7-day gate.
    const steps = productionSteps();
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(String(step.with?.['renovate-version'])).toBe(pin.version);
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
    // Docker Hub answers 403 on page 11 of this image's tags; Renovate keeps the 10 pages it fetched before then. The
    // cap, `RENOVATE_DOCKER_MAX_PAGES: '10'`, is set where gco-devkit's Renovate runs: gco-portfolio's
    // devkit-renovate.yml, outside this repository.
  });

  it('sets the release-age gate only where the allowlist says, so nothing lifts it for the image or renovate-version', () => {
    // A new entry fails here until a reviewer adds it, having checked it reaches neither dep. `stabilityDays` is the
    // old name Renovate migrates to `minimumReleaseAge` (0 becomes null, no gate), and devkit-ci validates without
    // --strict, so the old name passes the validator.
    const found = findKeys([
      'minimumReleaseAge',
      'stabilityDays',
      'minimumReleaseAgeBehaviour',
      'internalChecksFilter',
    ]);
    const files = RENOVATE_CONFIGS;
    expect(found).toEqual([
      { file: PRESET, key: 'minimumReleaseAge', value: '7 days', matchers: {} },
      {
        file: PRESET,
        key: 'minimumReleaseAge',
        value: '0 days',
        matchers: { matchPackageNames: ['@galanov-and-co/**', 'ghcr.io/galanov-and-co/**'] },
      },
      {
        file: PRESET,
        key: 'minimumReleaseAge',
        value: '0 days',
        matchers: { matchDatasources: ['github-tags'], matchPackageNames: ['galanov-and-co/**'] },
      },
      // The npm manager alone: the image pin and every renovate-version are custom.regex upgrades, out of its reach.
      {
        file: PRESET,
        key: 'minimumReleaseAge',
        value: '8 days',
        matchers: { matchManagers: ['npm'], matchPackageNames: ['!@galanov-and-co/**'] },
      },
      // Longer than the gco-runner image's gate, so a consumer's playwright PR never lands before the fleet bakes it.
      // npm-only and named packages: neither the image pin nor renovate-version is in reach.
      {
        file: PRESET,
        key: 'minimumReleaseAge',
        value: '10 days',
        matchers: {
          matchManagers: ['npm'],
          matchPackageNames: ['@playwright/test', 'playwright-core'],
        },
      },
      {
        file: 'renovate.json',
        key: 'minimumReleaseAge',
        value: '8 days',
        matchers: {
          matchDepTypes: ['pnpm.catalog.expo'],
          matchFileNames: ['tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml'],
        },
      },
      {
        file: 'renovate.json',
        key: 'minimumReleaseAge',
        value: '8 days',
        matchers: {
          matchFileNames: [
            'packages/agent/package.json',
            'packages/agent-pi/package.json',
            'packages/agent-claude/package.json',
            'packages/agent-codex/package.json',
          ],
          matchDepTypes: ['dependencies'],
        },
      },
      // pnpm alone: neither the image (ghcr.io/renovatebot/renovate) nor renovate-version (renovate) is in reach.
      {
        file: 'renovate.json',
        key: 'minimumReleaseAge',
        value: '8 days',
        matchers: {
          matchPackageNames: ['pnpm'],
          matchFileNames: [
            'package.json',
            'packages/i18n/probe-engines/package.json',
            'tools/create-gco-app/dependencies/package-manager/package.json',
            'packages/vrt-runner/Dockerfile',
          ],
        },
      },
    ]);
    // A preset pulled in by `extends` can set the same keys, so the extends lists are pinned too.
    expect(files.map((f) => readJson<{ extends?: string[] }>(f).extends)).toEqual([
      ['config:recommended', ':dependencyDashboard', 'group:monorepos'],
      ['local>galanov-and-co/gco-devkit//configs/renovate/default'],
      ['local>galanov-and-co/gco-devkit//configs/renovate/default'],
    ]);
  });

  it("the preset's manager moves every renovate-version, after the gate, in one PR with the image pin", () => {
    const preset = readJson<RenovateConfig>(PRESET);
    const managers = (preset.customManagers ?? []).filter((m) =>
      m.matchStrings.some((s) => s.includes('renovate-version')),
    );
    expect(managers).toHaveLength(1);
    const manager = managers[0]!;
    expect(
      manager,
      "npm, not docker: GHCR gives no publish timestamps and Docker Hub needs RENOVATE_DOCKER_MAX_PAGES <= 10, which only gco-devkit's Renovate run sets, so on docker every other repository's renovate-version would stay pending under the gate, silently",
    ).toMatchObject({
      datasourceTemplate: 'npm',
      depNameTemplate: 'renovate',
      versioningTemplate: 'npm',
    });
    // The public npm registry: a registryUrlTemplate elsewhere would find no release and propose no major.
    expect(manager).not.toHaveProperty('registryUrlTemplate');
    const watched = (file: string): boolean =>
      (manager.managerFilePatterns ?? []).some((p) => new RegExp(p.slice(1, -1)).test(file));
    const capture = (text: string): string[] =>
      manager.matchStrings.flatMap((s) =>
        [...text.matchAll(new RegExp(s, 'g'))].map((m) => m.groups?.['currentValue'] ?? ''),
      );
    expect(watched(TEMPLATE_RENOVATE_WORKFLOW)).toBe(true);
    expect(
      capture(readFileSync(path.join(DEVKIT_ROOT, TEMPLATE_RENOVATE_WORKFLOW), 'utf-8')),
    ).toEqual([pin.version]);
    // gco-portfolio's devkit-renovate.yml, which runs gco-devkit's Renovate.
    expect(watched('.github/workflows/devkit-renovate.yml')).toBe(true);
    // A scaffold's and gco-infra's workflow, which quotes with single quotes.
    expect(watched('.github/workflows/renovate.yml')).toBe(true);
    expect(capture("        with:\n          renovate-version: '43.1.2'\n")).toEqual(['43.1.2']);
    // A major-only value is not moved: it would run releases younger than the gate.
    expect(capture('\n          renovate-version: "43"\n')).toEqual([]);
    // Line-anchored: a comment quoting the key, or a value followed by a comment, is left alone.
    expect(capture("\n  # `renovate-version: '43.1.2'` in renovate.yml\n")).toEqual([]);
    expect(capture('\n          renovate-version: 43.1.2 # pinned\n')).toEqual([]);
    // gco-devkit groups the two deps, so a major moves the pin and the template's renovate-version in one green PR.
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
      ['--no-global', `${ACTION_DIR}/re2-canary.json`],
      ['--no-global', 'configs/preset.json', 'renovate.json'],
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

  it('validates the files as repository config, so a global-only option in one fails the step', () => {
    const r = run({ files: 'global-only.json' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('The "dockerMaxPages" option is a global option');
    expect(r.out).toContain('renovate-config-validator rejected global-only.json');
  });

  it('refuses a rule that regroups a package without setting automerge, before docker runs', () => {
    const write = (rule: object): void =>
      writeFileSync(path.join(workspace, 'regroup.json'), JSON.stringify({ packageRules: [rule] }));
    write({ groupName: 'svelte', matchPackageNames: ['svelte'] });
    const r = run({ files: 'regroup.json' });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      `regroup.json: the rule with groupName 'svelte' does not set automerge`,
    );
    expect(r.calls).toEqual([]);
    write({ groupName: 'svelte', matchPackageNames: ['svelte'], automerge: false });
    expect(run({ files: 'regroup.json' }).status).toBe(0);
  });

  it('fails the step when the validator rejects a config', () => {
    const r = run({ reject: ['renovate.json'] });
    expect(r.status).toBe(1);
    expect(r.out).toContain('::error title=Renovate validator::renovate-config-validator rejected');
  });

  it('passes --strict only when strict is true, and refuses any other value', () => {
    expect(validations(run({ strict: 'true' }))[1]).toEqual([
      '--no-global',
      '--strict',
      'configs/preset.json',
      'renovate.json',
    ]);
    expect(validations(run({ strict: 'false' }))[1]).toEqual([
      '--no-global',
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
    const warm = run();
    expect(warm.calls.find((c) => c.tool === 'docker' && c.args[0] === 'image')?.args).toEqual([
      'image',
      'inspect',
      pin.ref,
    ]);
    expect(warm.calls.some((c) => c.tool === 'docker' && c.args[0] === 'pull')).toBe(false);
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

  it("reads the caller's production major from its Renovate workflow, and passes only when the image runs it", () => {
    const ok = run({ renovateWorkflow: 'wf/current.yml' });
    expect(ok.status, ok.out).toBe(0);
    expect(validations(ok)).toHaveLength(2);
    // Another minor of the same major runs the same config grammar; its own gated bump moves it.
    const minor = run({ renovateWorkflow: 'wf/minor.yml' });
    expect(minor.status, minor.out).toBe(0);
    // No workflow named: no major check (an ambient EXPECT_MAJOR is ignored).
    expect(run().status).toBe(0);
  });

  it('fails a caller ahead of the image before docker runs, and says to re-run once gco-devkit has merged that major', () => {
    const next = Number(pin.major) + 1;
    const ahead = run({ renovateWorkflow: 'wf/next.yml' });
    expect(ahead.status).toBe(1);
    expect(ahead.out).toContain(
      `validates with Renovate ${pin.major}, and the caller runs Renovate ${next} in production. Re-run this job once gco-devkit has merged its Renovate ${next} pull request (branch renovate/create-gco-app-major-renovate)`,
    );
    expect(ahead.out).not.toContain('Merge this repository');
    expect(ahead.calls.filter((c) => c.tool === 'docker')).toEqual([]);
  });

  it('fails a caller behind the image before docker runs, and says to merge its own Renovate bump', () => {
    // Passing here would validate the caller's config with a grammar its production does not run.
    const behind = run({ renovateWorkflow: 'wf/prev.yml' });
    expect(behind.status).toBe(1);
    expect(behind.out).toContain(
      `validates with Renovate ${pin.major}, and the caller runs Renovate ${Number(pin.major) - 1} in production. Merge this repository's Renovate ${pin.major} pull request (approve it on the Dependency Dashboard if it waits there)`,
    );
    expect(behind.out).not.toContain('Re-run this job');
    expect(behind.calls.filter((c) => c.tool === 'docker')).toEqual([]);
  });

  it('refuses a workflow it cannot read one major from, or a renovate-version line the preset would not move', () => {
    for (const [renovateWorkflow, message] of [
      ['wf/none.yml', "expected one exact renovate-version value, found ''"],
      ['wf/two.yml', "expected one exact renovate-version value, found '43.1.2 43.2.0'"],
      [
        'wf/floating.yml',
        `wf/floating.yml line 4: write renovate-version as an exact version alone on its line (renovate-version: "${pin.version}")`,
      ],
      [
        'wf/comment.yml',
        'wf/comment.yml line 4: write renovate-version as an exact version alone on its line',
      ],
      ['wf/missing.yml', 'no such file in the workspace'],
      ['../wf/current.yml', 'name a path inside the workspace'],
    ] as const) {
      const r = run({ renovateWorkflow });
      expect(r.status, renovateWorkflow).toBe(1);
      expect(r.out, renovateWorkflow).toContain(message);
      expect(
        r.calls.filter((c) => c.tool === 'docker'),
        renovateWorkflow,
      ).toEqual([]);
    }
  });

  it("reads exactly the renovate-version lines the shared preset's manager moves", () => {
    // If the two disagreed, a repository could pass here on a major Renovate never moves, or be refused on one it does.
    const manager = (readJson<RenovateConfig>(PRESET).customManagers ?? []).find((m) =>
      m.matchStrings.some((x) => x.includes('renovate-version')),
    );
    const captured = (file: string): string | undefined =>
      new RegExp(manager?.matchStrings[0] ?? '$^').exec(
        readFileSync(path.join(workspace, file), 'utf-8'),
      )?.groups?.['currentValue'];
    for (const file of [
      'wf/current.yml',
      'wf/next.yml',
      'wf/prev.yml',
      'wf/minor.yml',
      'wf/floating.yml',
      'wf/comment.yml',
    ]) {
      const r = run({ renovateWorkflow: file });
      const refused = r.out.includes('write renovate-version as an exact version');
      expect(refused, file).toBe(captured(file) === undefined);
    }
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
  it("action.yml runs validate.sh with the inputs, and devkit-ci's renovate-config job runs the action on the three configs", () => {
    const action = parseYaml(readFileSync(path.join(ACTION_DIR, 'action.yml'), 'utf-8')) as {
      inputs: Record<string, unknown>;
      runs: {
        using: string;
        steps: { shell?: string; run?: string; env?: Record<string, string> }[];
      };
    };
    // renovate-major is gone: renovate-workflow reads the major instead of a caller repeating it.
    expect(Object.keys(action.inputs)).toEqual(['files', 'strict', 'renovate-workflow']);
    expect(action.runs.using).toBe('composite');
    expect(action.runs.steps).toHaveLength(1);
    expect(action.runs.steps[0]).toMatchObject({
      shell: 'bash',
      run: 'bash "$GITHUB_ACTION_PATH/validate.sh"',
      env: {
        FILES: '${{ inputs.files }}',
        STRICT: '${{ inputs.strict }}',
        RENOVATE_WORKFLOW: '${{ inputs.renovate-workflow }}',
      },
    });
    expect(Object.keys(action.runs.steps[0]?.env ?? {}).sort()).toEqual([
      'FILES',
      'RENOVATE_WORKFLOW',
      'STRICT',
    ]);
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
    expect(String(step?.with?.['files']).split(/\s+/)).toEqual([...RENOVATE_CONFIGS]);
    expect(step?.with?.['renovate-workflow']).toBe(TEMPLATE_RENOVATE_WORKFLOW);
    // The job must outlast a pull and a validation that both run to their limits and their 10 s kill grace, plus a
    // minute for setup and checkout (8 s measured), so the action, not the job limit, names what stalled.
    expect((job['timeout-minutes'] ?? 0) * 60).toBeGreaterThanOrEqual(
      limit('PULL_LIMIT_S') + 10 + limit('RUN_LIMIT_S') + 10 + 60,
    );
  });
});

describe('validate-renovate-config: a Renovate major reaches no repository before gco-devkit validates the preset on it', () => {
  type Rule = RenovateConfig['packageRules'][number];
  const isRenovateMajor = (r: Rule): boolean =>
    JSON.stringify(r.matchManagers) === '["custom.regex"]' &&
    JSON.stringify(r.matchDepNames) === '["renovate"]' &&
    JSON.stringify(r.matchUpdateTypes) === '["major"]';

  it('the preset holds every Renovate major for Dependency Dashboard approval by default, and only named holds set approval', () => {
    // The hold is the only fail-closed default for a repository without the renovate-config workflow, so approval is
    // allowlisted like the gate: a later rule anywhere that sets it (a broad "majors open without approval" rule, one
    // matched by manager alone, a hold narrowed by file) fails here. The other `true` entries each defer one blocked
    // update, named by package, until its blocking issue closes; the preset's first holds every major for review
    // (gco-portfolio#236), the UI libraries rule turns it off for our UI packages, and devkit's first-party pins for
    // the pins a release waits on.
    // `masterIssueApproval` is its old name, which Renovate migrates to `dependencyDashboardApproval`.
    const renovateMajor = {
      matchManagers: ['custom.regex'],
      matchDepNames: ['renovate'],
      matchUpdateTypes: ['major'],
    };
    expect(findKeys(['dependencyDashboardApproval', 'masterIssueApproval'])).toEqual([
      {
        file: PRESET,
        key: 'dependencyDashboardApproval',
        value: true,
        matchers: { matchUpdateTypes: ['major'] },
      },
      {
        file: PRESET,
        key: 'dependencyDashboardApproval',
        value: false,
        matchers: {
          matchPackageNames: [
            '@galanov-and-co/gco-ui-library',
            '@galanov-and-co/headless-components',
          ],
        },
      },
      {
        file: PRESET,
        key: 'dependencyDashboardApproval',
        value: true,
        matchers: { matchPackageNames: ['stylelint-use-logical'], matchUpdateTypes: ['major'] },
      },
      { file: PRESET, key: 'dependencyDashboardApproval', value: true, matchers: renovateMajor },
      {
        file: 'renovate.json',
        key: 'dependencyDashboardApproval',
        value: false,
        matchers: renovateMajor,
      },
      {
        file: 'renovate.json',
        key: 'dependencyDashboardApproval',
        value: false,
        matchers: {
          matchFileNames: ['tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml'],
          matchPackageNames: ['@galanov-and-co/**'],
        },
      },
      {
        file: TEMPLATE_RENOVATE_JSON,
        key: 'dependencyDashboardApproval',
        value: false,
        matchers: renovateMajor,
      },
    ]);
  });

  it("every Renovate-major PR says when to merge it, and gco-devkit's says to merge the others next", () => {
    // The approver on a Dependency Dashboard sees only "Update dependency renovate to vN"; the note is what tells
    // them, and whoever merges, to wait for gco-devkit. prBodyNotes is mergeable, so the preset's note also reaches
    // the repositories that opt out of the approval.
    const [hold] = readJson<RenovateConfig>(PRESET).packageRules.filter(isRenovateMajor);
    expect(hold?.prBodyNotes).toHaveLength(1);
    expect(hold?.prBodyNotes?.[0]).toContain(
      "Merge this only after gco-devkit's Renovate {{{newMajor}}} pull request (branch `renovate/create-gco-app-major-renovate`) has merged",
    );
    const [devkit] = readJson<RenovateConfig>('renovate.json').packageRules.filter(isRenovateMajor);
    expect(devkit?.prBodyNotes).toHaveLength(1);
    expect(devkit?.prBodyNotes?.[0]).toContain(
      "Merge every other repository's Renovate {{{newMajor}}} pull request next",
    );
    // The group's branch is the one the notes and the action's message name.
    const group = readJson<RenovateConfig>('renovate.json').packageRules.find(
      (r) => r.groupName === 'renovate',
    );
    const { additionalBranchPrefix, groupSlug } = (group ?? {}) as {
      additionalBranchPrefix?: string;
      groupSlug?: string;
    };
    expect(`renovate/${additionalBranchPrefix ?? ''}major-${groupSlug}`).toBe(
      'renovate/create-gco-app-major-renovate',
    );
  });

  it('only a repository whose CI holds the bump turns the approval off: gco-devkit and the scaffold template', () => {
    // gco-devkit: its renovate-config job runs the action with renovate-workflow (asserted above).
    const devkit = readJson<RenovateConfig>('renovate.json').packageRules.filter(isRenovateMajor);
    expect(devkit.map((r) => r.dependencyDashboardApproval)).toEqual([false]);
    // The template: renovate.json turns it off, and renovate-config.yml runs the action with renovate-workflow on
    // every pull request that touches renovate.yml, so the bump stays red until gco-devkit runs the same major.
    const template =
      readJson<RenovateConfig>(TEMPLATE_RENOVATE_JSON).packageRules.filter(isRenovateMajor);
    expect(template.map((r) => r.dependencyDashboardApproval)).toEqual([false]);
    type Step = { uses?: string; with?: Record<string, unknown> } & Record<string, unknown>;
    const workflow = parseYaml(
      readFileSync(path.join(DEVKIT_ROOT, TEMPLATE_RENOVATE_CONFIG_WORKFLOW), 'utf-8'),
    ) as {
      on: Record<string, { paths?: string[] } | null>;
      permissions?: unknown;
      jobs: Record<string, Record<string, unknown> & { steps?: Step[] }>;
    };
    // Exactly pull requests touching what it validates or reads, itself included.
    expect(Object.keys(workflow.on)).toEqual(['pull_request']);
    expect(workflow.on['pull_request']?.paths).toEqual([
      'renovate.json',
      '.github/workflows/renovate.yml',
      '.github/workflows/renovate-config.yml',
    ]);
    // Read-only, and nothing that lets the hold pass without running: no `if` and no `continue-on-error` on the job
    // or any step, no job-level permissions.
    expect(workflow.permissions).toEqual({ contents: 'read' });
    const jobs = Object.values(workflow.jobs);
    expect(jobs).toHaveLength(1);
    for (const job of jobs) {
      for (const key of ['if', 'continue-on-error', 'permissions'])
        expect(job, key).not.toHaveProperty(key);
      for (const st of job.steps ?? [])
        for (const key of ['if', 'continue-on-error']) expect(st, key).not.toHaveProperty(key);
    }
    const steps = jobs.flatMap((j) => j.steps ?? []);
    const action = steps.find((st) =>
      st.uses?.startsWith('galanov-and-co/gco-devkit/.github/actions/validate-renovate-config@'),
    );
    expect(action?.uses).toBe(
      'galanov-and-co/gco-devkit/.github/actions/validate-renovate-config@v1',
    );
    expect(action?.with).toEqual({
      files: 'renovate.json',
      strict: 'true',
      'renovate-workflow': '.github/workflows/renovate.yml',
    });
    expect(
      steps.find((st) => st.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials'],
    ).toBe(false);
  });
});
