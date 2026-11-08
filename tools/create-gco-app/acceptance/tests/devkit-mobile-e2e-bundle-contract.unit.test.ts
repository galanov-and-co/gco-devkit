/**
 * UNIT — the Android E2E reusable installs a build that carries its own JS.
 *
 * WHAT IS GUARDED. `gco-mobile-e2e-android.yml` attaches no bundler: there is no Metro
 * process anywhere in the job, by design, because `portfolio/rules/mobile/testing.md` §4
 * requires `pnpm test:e2e` to stay runnable against an INSTALLED build with no bundler
 * attached, whatever variant CI installs. A React Native DEBUG build embeds no
 * `index.android.bundle` — it fetches JS from Metro, and with dev support on it red-boxes
 * rather than falling back to whatever sits in `assets/`. Pair the two and the app never
 * runs a line of JS, so every flow fails its first assertion regardless of what the app
 * does. That is precisely what shipped: the job built `assembleDebug` and installed
 * `app-debug.apk` from its introduction until 2026-08-26 (gco-devkit#294), and every
 * caller run in that window failed 5/5 — read, for weeks, as an app routing defect
 * (nightale#20) rather than as a harness that never gave the app a chance.
 *
 * WHY A TEST AND NOT A COMMENT. The failure is SILENT at every point where someone would
 * look: the APK builds, `adb install -r` reports `Success`, the emulator boots, Maestro
 * runs. The only symptom is an assertion failure twenty minutes later that looks exactly
 * like an app bug. A comment saying "keep the variant release" is the same hand-sync that
 * produced the defect; the job now also verifies the bundle at build time, and this file
 * is the gate on the invariants that verification depends on.
 *
 * WHY DERIVED RATHER THAN LITERAL. The variant appears in two places — the Gradle task
 * and the path of the APK that gets installed — and a fix that changes one without the
 * other reintroduces the bug in a new spelling (`assembleRelease` + `app-debug.apk`
 * installs a stale or absent artifact). So the expected APK path is DERIVED from the
 * Gradle task actually present in the file, and the install command is required to name
 * the `APK_PATH` env rather than a literal, which is what makes the two unable to drift.
 *
 * WHY `.unit.test.ts`. It reads only `DEVKIT_ROOT` — devkit's own workflow, no generated
 * scaffold — so per `devkit/how-to/update-acceptance-suite.md` it belongs under the
 * DEFAULT config, where it gates every PR, rather than in the acceptance tiers. Same
 * argument as the sibling `devkit-*.unit.test.ts` files. It imports the leaf
 * `devkit-root` module, never `harness/index.ts`, whose barrel installs process-signal
 * handlers at import time.
 */

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-mobile-e2e-android.yml');

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  /** Step-level `env:`. Only literal values are reproduced when a step's script is executed. */
  env?: Record<string, string>;
  /** `with:` inputs. Only the emulator runner's `script` and the upload's `path` matter here. */
  with?: { script?: string; path?: string };
  'working-directory'?: string;
}

interface Job {
  env?: Record<string, string>;
  steps?: Step[];
}

interface WorkflowInput {
  required?: boolean;
  type?: string;
  default?: unknown;
}

let job: Job;
let inputs: Record<string, WorkflowInput>;

/** The #294 step's name, which is also what the header comment and the error text call it. */
const BUNDLE_CHECK_STEP = 'Verify the APK embeds the JS bundle';
const CONFIGURE_STEP = 'Configure the API base URL';
const API_URL_CHECK_STEP = 'Verify the APK carries the API base URL';
const BOTH_INPUTS_STEP = 'Refuse api-base-url and api-origin together';

/**
 * The #294 bundle check, found by what it IS rather than by the entry name it mentions.
 *
 * "The first step whose `run` names `index.android.bundle`" stopped identifying it the
 * moment a second step had reason to open that entry: delete the #294 check and such a
 * selector falls through to whatever else names the file, and the guard stays green on a
 * step that does not check what #294 needs checked. So the step must carry its name, the
 * `unzip -l` listing, and the error that names #294.
 */
function bundleCheckIndex(steps: readonly Step[]): number {
  return steps.findIndex(
    (step) =>
      step.name === BUNDLE_CHECK_STEP &&
      (step.run ?? '').includes('unzip -l') &&
      (step.run ?? '').includes('gco-devkit#294'),
  );
}

function stepNamed(name: string): Step {
  const step = (job.steps ?? []).find((candidate) => candidate.name === name);
  if (step?.run === undefined) {
    throw new Error(`no step named "${name}" with a run: body in the android-e2e job`);
  }
  return step;
}

/** Every command string the job executes, whatever mechanism carries it. */
const commands = (): string[] => [
  ...(job.steps ?? []).map((step) => step.run ?? ''),
  // The emulator runner takes its commands as an input, not as `run:` — a bundler
  // started there would be just as fatal to §4, so it is read the same way.
  ...(job.steps ?? []).map((step) => step.with?.script ?? ''),
];

beforeAll(async () => {
  const parsed = parseYaml(await readFile(WORKFLOW, 'utf8')) as { jobs?: Record<string, Job> };
  const found = parsed.jobs?.['android-e2e'];
  inputs =
    (parsed as { on?: { workflow_call?: { inputs?: Record<string, WorkflowInput> } } }).on
      ?.workflow_call?.inputs ?? {};
  if (found?.steps === undefined || found.steps.length === 0) {
    throw new Error(`no android-e2e job with steps parsed from ${path.basename(WORKFLOW)}`);
  }
  job = found;
});

/**
 * The build variant, read off the Gradle task the job actually runs.
 *
 * Throws rather than defaulting: a job with no recognisable assemble task is a job whose
 * variant this file cannot police, and a guard that silently passes on a shape it does
 * not understand is worse than no guard.
 */
function assembledVariant(): string {
  const variants = new Set(
    commands()
      .flatMap((command) => [
        ...command.matchAll(/\bgradlew\b[^\n]*\bassemble([A-Z][A-Za-z0-9]*)/g),
      ])
      .map((match) => match[1]?.toLowerCase())
      .filter((variant): variant is string => variant !== undefined),
  );

  const [variant, ...extra] = [...variants];
  if (variant === undefined) {
    throw new Error('no `./gradlew assemble<Variant>` invocation found in the android-e2e job');
  }
  if (extra.length > 0) {
    throw new Error(`the job assembles more than one variant: ${[...variants].join(', ')}`);
  }

  return variant;
}

describe('gco-mobile-e2e-android — the installed APK carries its own JS', () => {
  it('assembles a variant that embeds the bundle, never a debuggable one', () => {
    // `contains('debug')`, not `=== 'debug'`: a flavoured project's `assembleLiteDebug`
    // is the same defect wearing a longer name. This mirrors the test
    // `@sentry/react-native`'s own gradle integration applies to decide the same thing.
    expect(
      assembledVariant().includes('debug'),
      'a React Native debug build embeds no index.android.bundle and this job attaches no ' +
        'bundler, so the app would have no JS to run (gco-devkit#294)',
    ).toBe(false);
  });

  it('derives the installed APK path from the variant it assembles', () => {
    const variant = assembledVariant();

    expect(
      job.env?.['APK_PATH'],
      'APK_PATH must name the artifact the Gradle task above actually produces — a variant ' +
        'changed in one place and not the other installs a stale or absent APK',
    ).toBe(`android/app/build/outputs/apk/${variant}/app-${variant}.apk`);
  });

  it('installs by way of APK_PATH rather than a literal path', () => {
    // This is what makes the assertion above load-bearing rather than decorative: with a
    // literal path in the install command, APK_PATH could be perfectly correct and
    // completely unused.
    const install = commands().find((command) => command.includes('adb install'));

    expect(install, 'no `adb install` command found in the android-e2e job').toBeDefined();
    expect(
      install,
      'the install must reference the APK_PATH env so it cannot drift from the build',
    ).toContain('env.APK_PATH');
  });

  it('verifies the bundle is in the APK before an emulator is booted', () => {
    const steps = job.steps ?? [];
    const verifyAt = bundleCheckIndex(steps);
    const emulatorAt = steps.findIndex((step) =>
      (step.uses ?? '').startsWith('reactivecircus/android-emulator-runner@'),
    );

    expect(
      verifyAt,
      `no "${BUNDLE_CHECK_STEP}" step lists the APK with unzip -l and names gco-devkit#294`,
    ).toBeGreaterThanOrEqual(0);
    expect(emulatorAt, 'no android-emulator-runner step found').toBeGreaterThanOrEqual(0);
    expect(
      verifyAt,
      'the check must precede the emulator: booting one takes minutes and turns a build ' +
        'defect into what reads as an app failure',
    ).toBeLessThan(emulatorAt);
  });

  it('starts no bundler anywhere in the job', () => {
    // The other way to make the flows pass, and the one §4 exists to forbid. It would go
    // green while retiring the rule, so it has to fail HERE rather than in review.
    const bundlers = /\b(expo start|react-native start|metro (start|serve)|expo-cli start)\b/;
    const offenders = commands().filter((command) => bundlers.test(command));

    expect(
      offenders,
      'portfolio/rules/mobile/testing.md §4: pnpm test:e2e must stay runnable against an ' +
        'installed build with NO bundler attached, whatever variant CI installs',
    ).toEqual([]);
  });

  it("uploads Maestro's own failure evidence, not just the flow directory", () => {
    // Maestro records a failure — the screenshot at the moment of the assertion, the view
    // hierarchy, the command log — under `~/.maestro/tests/`, never in the flow directory.
    // Globbing only the flow directory uploaded literally nothing on every failing run,
    // which is the state this job spent its whole life in. Assert the staged directory is
    // both written and uploaded, keyed on the same env so the two cannot drift apart.
    const staged = job.env?.['MAESTRO_DEBUG_DIR'];
    const collect = (job.steps ?? []).find((step) => (step.run ?? '').includes('.maestro/tests'));
    const upload = (job.steps ?? []).find((step) =>
      (step.uses ?? '').startsWith('actions/upload-artifact@'),
    );

    expect(staged, 'no MAESTRO_DEBUG_DIR declared in the job env').toBeDefined();
    expect(collect, "no step stages Maestro's own debug output for upload").toBeDefined();
    expect(collect?.run).toContain('MAESTRO_DEBUG_DIR');
    expect(
      String(upload?.with?.path ?? ''),
      'the artifact upload must include the staged debug output, or a failing run uploads nothing',
    ).toContain('env.MAESTRO_DEBUG_DIR');
  });

  it("runs the project's own E2E script, the same command a developer runs", () => {
    const script =
      (job.steps ?? []).find((step) =>
        (step.uses ?? '').startsWith('reactivecircus/android-emulator-runner@'),
      )?.with?.script ?? '';

    expect(
      script,
      'portfolio/rules/mobile/testing.md §1 names `pnpm test:e2e` as the E2E suite; CI ' +
        'invoking Maestro directly lets the two diverge silently',
    ).toMatch(/\bpnpm (run )?test:e2e\b/);
  });
});

// ─── api-base-url (gco-portfolio#98) ──────────────────────────────────────────
//
// WHAT IS GUARDED. The job builds a Release APK, and Metro inlines `EXPO_PUBLIC_*` values
// into its bundle at build time. With no channel for one, every caller's APK carried the
// app's LOCAL default (`http://localhost:3000` in the scaffold), so every flow
// that signs in was pointed at the emulator's own loopback. `api-base-url` is that channel:
// exported as `EXPO_PUBLIC_API_BASE_URL` only when set, refused unless it is an `https://`
// base URL of plain ASCII, and proved present in the built bundle before an emulator boots.
//
// WHY THE SCRIPTS ARE EXECUTED, NOT READ. Both steps are shell. What decides the outcome is
// how bash evaluates them under the options GitHub runs `run:` with — `bash --noprofile
// --norc -eo pipefail` — so each case runs the step's own `run:` body, taken from the YAML,
// that way, with the step's literal `env:` entries reproduced.

let scratch: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'devkit-mobile-e2e-api-base-url-'));
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

let runCount = 0;

interface StepRun {
  status: number | null;
  stdout: string;
  githubEnv: string;
}

/** The step's `env:` entries that are literal — expressions are supplied by the caller. */
function literalEnv(step: Step): Record<string, string> {
  return Object.fromEntries(
    Object.entries(step.env ?? {}).filter(([, value]) => !String(value).includes('${{')),
  );
}

async function runStep(
  step: Step,
  env: Record<string, string>,
  body: string = step.run ?? '',
  cwd: string = scratch,
): Promise<StepRun> {
  runCount += 1;
  const dir = path.join(scratch, `run-${runCount}`);
  await mkdir(dir);
  const script = path.join(scratch, `run-${runCount}.sh`);
  const githubEnv = path.join(scratch, `run-${runCount}.env`);
  await writeFile(script, body);
  await writeFile(githubEnv, '');
  const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
    encoding: 'utf8',
    cwd,
    env: {
      PATH: process.env['PATH'] ?? '',
      GITHUB_ENV: githubEnv,
      RUNNER_TEMP: dir,
      ...literalEnv(step),
      ...env,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    githubEnv: await readFile(githubEnv, 'utf8'),
  };
}

/** Lines the runner would read as a workflow command of the given kind. */
const commandLines = (stdout: string, kind: 'error' | 'warning'): string[] =>
  stdout.split('\n').filter((line) => line.startsWith(`::${kind}::`));

const REFUSAL =
  '::error::api-base-url must be an https:// base URL made of ASCII host, optional port and ' +
  'path characters, with no trailing slash, query, fragment, credentials or whitespace. ' +
  'Nothing was exported.';

const NO_INPUT_WARNING =
  '::warning::No api-origin or api-base-url input: nothing is exported, so this APK is built ' +
  "against the app's own default API address. Pass api-origin (or api-base-url, for an app " +
  'that reads EXPO_PUBLIC_API_BASE_URL) from the caller to point the flows at a deployed backend.';

const ORIGIN_NOT_HTTPS = '::error::api-origin must be an https:// origin. Nothing was exported.';

const ORIGIN_CHECK_MISSING =
  "::error::api-origin is checked by the app's own openapi-check-origin, which this app does not " +
  'have: it comes with @galanov-and-co/openapi-toolkit 2.2.0 or later. Nothing was exported.';

/** The error line for an origin the client's own check refuses, with that check's whole message. */
const originRefusal = (origin: string): string =>
  "::error::api-origin was refused, and nothing was exported. The app's origin check says: " +
  'configure({ origin }) takes scheme://host[:port] over http or https, with no credentials, path, ' +
  'query, fragment or whitespace, or a form the URL parser rewrites, such as a default port, a ' +
  `non-ASCII host or a numeric shorthand: ${origin.replaceAll('\r', '\\r').replaceAll('\n', '\\n')}`;

/**
 * A component directory whose `node_modules/.bin` holds `openapi-check-origin` as pnpm links it:
 * a shim onto the toolkit's own bin in this repo, so the step runs the client's real check.
 */
async function appWithOriginCheck(): Promise<string> {
  runCount += 1;
  const dir = path.join(scratch, `app-${runCount}`);
  await mkdir(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  const bin = path.join(DEVKIT_ROOT, 'packages/openapi-toolkit/bin/openapi-check-origin.mjs');
  const shim = path.join(dir, 'node_modules', '.bin', 'openapi-check-origin');
  await writeFile(shim, `#!/bin/sh\nexec node ${JSON.stringify(bin)} "$@"\n`, { mode: 0o755 });
  return dir;
}

const BOTH_REFUSAL =
  '::error::api-base-url and api-origin were both passed. Pass api-origin for an app that reads ' +
  'EXPO_PUBLIC_API_ORIGIN, or api-base-url for one that reads EXPO_PUBLIC_API_BASE_URL, not both.';

describe('gco-mobile-e2e-android — api-base-url reaches the release bundle', () => {
  it('declares api-base-url as an optional string input defaulting to empty', () => {
    expect(inputs['api-base-url']).toEqual({
      description: expect.any(String) as unknown,
      required: false,
      type: 'string',
      default: '',
    });
  });

  it('declares api-origin as an optional string input defaulting to empty', () => {
    expect(inputs['api-origin']).toEqual({
      description: expect.any(String) as unknown,
      required: false,
      type: 'string',
      default: '',
    });
  });

  it('passes the inputs to scripts only through step env, never inside a run: body', () => {
    const inRun = (job.steps ?? []).filter((step) =>
      /inputs\.api-(base-url|origin)/.test(step.run ?? ''),
    );
    expect(inRun.map((step) => step.name)).toEqual([]);
    for (const name of [CONFIGURE_STEP, BOTH_INPUTS_STEP]) {
      expect(stepNamed(name).env?.['API_BASE_URL']).toBe('${{ inputs.api-base-url }}');
      expect(stepNamed(name).env?.['API_ORIGIN']).toBe('${{ inputs.api-origin }}');
    }
  });

  it('refuses both inputs together in the first step, before anything is checked out or built', () => {
    expect(job.steps?.[0]?.name).toBe(BOTH_INPUTS_STEP);
  });

  it('keeps the bundle entry name out of the new steps, so the #294 selector cannot fall through', () => {
    expect(stepNamed(CONFIGURE_STEP).run).not.toContain('index.android.bundle');
    expect(stepNamed(API_URL_CHECK_STEP).run).not.toContain('index.android.bundle');
    expect(stepNamed(API_URL_CHECK_STEP).env?.['BUNDLE_ENTRY']).toBe('assets/index.android.bundle');
  });

  it('finds no #294 check once that step is gone, whatever else opens the bundle', () => {
    // The mutation the retargeted selector exists for: delete the #294 step and the
    // selector must come back empty rather than settle on the api-base-url check.
    const steps = job.steps ?? [];
    expect(bundleCheckIndex(steps)).toBeGreaterThanOrEqual(0);
    expect(bundleCheckIndex(steps.filter((step) => step.name !== BUNDLE_CHECK_STEP))).toBe(-1);
  });

  it('configures before prebuild and verifies after the build and the #294 check, before the emulator', () => {
    const names = (job.steps ?? []).map((step) => step.name ?? step.uses ?? '');
    const at = (name: string): number => names.indexOf(name);
    const emulatorAt = (job.steps ?? []).findIndex((step) =>
      (step.uses ?? '').startsWith('reactivecircus/android-emulator-runner@'),
    );

    expect(at(CONFIGURE_STEP)).toBeGreaterThanOrEqual(0);
    expect(at(CONFIGURE_STEP)).toBeLessThan(
      at('Prebuild Android project (Continuous Native Generation)'),
    );
    expect(at(API_URL_CHECK_STEP)).toBeGreaterThan(at('Build release APK'));
    expect(at(API_URL_CHECK_STEP)).toBeGreaterThan(at(BUNDLE_CHECK_STEP));
    expect(at(API_URL_CHECK_STEP)).toBeLessThan(emulatorAt);
  });
});

describe('the both-inputs refusal, executed as GitHub runs it', () => {
  it('fails when both inputs are passed', async () => {
    const run = await runStep(stepNamed(BOTH_INPUTS_STEP), {
      API_BASE_URL: 'https://staging.example.test/api',
      API_ORIGIN: 'https://staging.example.test',
    });
    expect(run.status).toBe(1);
    expect(commandLines(run.stdout, 'error')).toEqual([BOTH_REFUSAL]);
  });

  it.each([
    ['neither', { API_BASE_URL: '', API_ORIGIN: '' }],
    ['api-base-url alone', { API_BASE_URL: 'https://staging.example.test/api', API_ORIGIN: '' }],
    ['api-origin alone', { API_BASE_URL: '', API_ORIGIN: 'https://staging.example.test' }],
  ])('passes with %s', async (_case, env) => {
    const run = await runStep(stepNamed(BOTH_INPUTS_STEP), env);
    expect(run.status).toBe(0);
    expect(commandLines(run.stdout, 'error')).toEqual([]);
  });
});

describe('the Configure step, executed as GitHub runs it', () => {
  it('row 1 — empty inputs export nothing and warn', async () => {
    const run = await runStep(stepNamed(CONFIGURE_STEP), { API_BASE_URL: '', API_ORIGIN: '' });
    expect(run.status).toBe(0);
    expect(run.githubEnv).toBe('');
    expect(commandLines(run.stdout, 'warning')).toEqual([NO_INPUT_WARNING]);
    expect(commandLines(run.stdout, 'error')).toEqual([]);
  });

  it.each([
    'https://staging.example.test/api',
    'https://staging.example.test',
    'https://staging.example.test:8443/api/v1',
    'https://10.0.2.2/api',
    'https://a-b.example.test/a_b.c~d',
  ])('row 3 — exports %s exactly, and nothing else', async (value) => {
    const run = await runStep(stepNamed(CONFIGURE_STEP), { API_BASE_URL: value });
    expect(run.status).toBe(0);
    expect(run.githubEnv).toBe(`EXPO_PUBLIC_API_BASE_URL=${value}\n`);
    expect(commandLines(run.stdout, 'error')).toEqual([]);
    expect(commandLines(run.stdout, 'warning')).toEqual([]);
  });

  it.each([
    ['row 5 — no scheme', 'staging.example.test/api'],
    ['row 5 — relative', '/api'],
    ['row 6 — cleartext', 'http://staging.example.test/api'],
    ['row 6 — another scheme', 'ftp://staging.example.test/api'],
    ['row 7 — embedded newline', 'https://staging.example.test/api\nNODE_OPTIONS=--inspect'],
    ['row 7 — trailing newline', 'https://staging.example.test/api\n'],
    ['row 7 — embedded space', 'https://staging.example.test/a pi'],
    ['row 7 — tab', 'https://staging.example.test/api\t'],
    ['row 8 — whitespace only', '   '],
    ['row 9 — double quote', 'https://staging.example.test/"api'],
    ['row 9 — single quote', "https://staging.example.test/'api"],
    ['row 9 — backslash', 'https://staging.example.test/\\api'],
    ['row 9 — dollar', 'https://staging.example.test/$api'],
    ['row 9 — query', 'https://staging.example.test/api?x=1'],
    ['row 9 — fragment', 'https://staging.example.test/api#x'],
    ['row 9 — credentials', 'https://user:pw@staging.example.test/api'],
    ['row 9 — non-ASCII host', 'https://bücher.example.test/api'],
    ['row 9 — non-ASCII path', 'https://staging.example.test/äpi'],
    ['row 10 — trailing slash', 'https://staging.example.test/api/'],
    ['row 10 — bare-origin trailing slash', 'https://staging.example.test/'],
    ['host starts with a hyphen', 'https://-staging.example.test/api'],
    ['host starts with a dot', 'https://.example.test/api'],
    ['empty host', 'https:///api'],
    ['empty port', 'https://staging.example.test:/api'],
  ])('%s — refused, and nothing reaches GITHUB_ENV', async (_row, value) => {
    const run = await runStep(stepNamed(CONFIGURE_STEP), { API_BASE_URL: value });
    expect(run.status).toBe(1);
    expect(run.githubEnv).toBe('');
    expect(commandLines(run.stdout, 'error')).toEqual([REFUSAL]);
  });

  it("checks api-origin with the app's own openapi-check-origin, and has no rule of its own", () => {
    const step = stepNamed(CONFIGURE_STEP);
    expect(step.run).toContain('node_modules/.bin/openapi-check-origin "$API_ORIGIN"');
    expect(step.run).not.toMatch(/API_ORIGIN" =~/);
    expect(step['working-directory']).toBe('${{ inputs.component-path }}');
    const names = (job.steps ?? []).map((each) => each.name);
    expect(names.indexOf(CONFIGURE_STEP)).toBeGreaterThan(names.indexOf('Install dependencies'));
  });

  it.each([
    'https://staging.example.test',
    'https://staging.example.test:8443',
    'https://10.0.2.2',
    'https://staging.example.test/',
  ])('exports api-origin %s exactly as EXPO_PUBLIC_API_ORIGIN, and nothing else', async (value) => {
    const run = await runStep(
      stepNamed(CONFIGURE_STEP),
      { API_BASE_URL: '', API_ORIGIN: value },
      undefined,
      await appWithOriginCheck(),
    );
    expect(run.status).toBe(0);
    expect(run.githubEnv).toBe(`EXPO_PUBLIC_API_ORIGIN=${value}\n`);
    expect(commandLines(run.stdout, 'error')).toEqual([]);
    expect(commandLines(run.stdout, 'warning')).toEqual([]);
  });

  it.each([
    ['a default port', 'https://app.test:443'],
    ['a port with a leading zero', 'https://staging.example.test:08443'],
    ['a numeric shorthand host', 'https://127.1'],
    ['a path', 'https://staging.example.test/api'],
    ['an embedded newline', 'https://staging.example.test\nNODE_OPTIONS=--inspect'],
    ['a carriage return', 'https://staging.example.test\r::warning::x'],
    ['a query', 'https://staging.example.test?x=1'],
    ['credentials', 'https://user:pw@staging.example.test'],
    ['a non-ASCII host', 'https://bücher.example.test'],
    ['an empty port', 'https://staging.example.test:'],
  ])(
    "an api-origin with %s fails the job with the client's own message, and nothing reaches GITHUB_ENV",
    async (_case, value) => {
      const run = await runStep(
        stepNamed(CONFIGURE_STEP),
        { API_BASE_URL: '', API_ORIGIN: value },
        undefined,
        await appWithOriginCheck(),
      );
      expect(run.status).toBe(1);
      expect(run.githubEnv).toBe('');
      expect(commandLines(run.stdout, 'error')).toEqual([originRefusal(value)]);
      expect(commandLines(run.stdout, 'warning')).toEqual([]);
    },
  );

  it.each([
    ['cleartext', 'http://staging.example.test'],
    ['no scheme', 'staging.example.test'],
  ])('an api-origin with %s is refused as not https, and nothing reaches GITHUB_ENV', async (_case, value) => {
    const run = await runStep(
      stepNamed(CONFIGURE_STEP),
      { API_BASE_URL: '', API_ORIGIN: value },
      undefined,
      await appWithOriginCheck(),
    );
    expect(run.status).toBe(1);
    expect(run.githubEnv).toBe('');
    expect(commandLines(run.stdout, 'error')).toEqual([ORIGIN_NOT_HTTPS]);
  });

  it('fails the job, exporting nothing, for an app with no openapi-check-origin', async () => {
    const run = await runStep(stepNamed(CONFIGURE_STEP), {
      API_BASE_URL: '',
      API_ORIGIN: 'https://staging.example.test',
    });
    expect(run.status).toBe(1);
    expect(run.githubEnv).toBe('');
    expect(commandLines(run.stdout, 'error')).toEqual([ORIGIN_CHECK_MISSING]);
  });
});

// ─── A real zip, so the check runs the real `unzip` against a real entry ─────

/** A stored (uncompressed) zip holding the given entries — enough for `unzip -p`. */
function storedZip(entries: readonly (readonly [string, Buffer])[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const VALUE = 'https://staging.example.test/api';
/**
 * Well past any pipe buffer. The real bundle is ~8.7 MB with the URL early in it, and that
 * shape is what broke `unzip -p … | grep -q` under pipefail: grep exits on the first match,
 * unzip dies of SIGPIPE writing the rest, and the pipeline reports "not found". A fixture
 * that fits in one pipe buffer would pass that broken form, so the value is followed by
 * 1 MiB of bytes that must still be written after the match. grep matches whole lines, so
 * the value's line ends first, as it does in the real bundle; a value inside a 1 MiB line
 * makes grep read everything before it can answer, and the broken form passes.
 */
const TRAILING = Buffer.alloc(1024 * 1024, 0x61);

async function apkWith(bundle: Buffer): Promise<string> {
  runCount += 1;
  const apk = path.join(scratch, `app-${runCount}.apk`);
  await writeFile(apk, storedZip([['assets/index.android.bundle', bundle]]));
  return apk;
}

const bundleWithValue = (): Buffer => Buffer.concat([Buffer.from(`var a="${VALUE}";\n`), TRAILING]);
const bundleWithoutValue = (): Buffer =>
  Buffer.concat([Buffer.from('var a="http://localhost/api";\n'), TRAILING]);

const MISSING =
  `::error::EXPO_PUBLIC_API_BASE_URL is set to ${VALUE}, but assets/index.android.bundle in ` +
  'the APK does not contain it, so the app was not built against it. Check that the app reads ' +
  'EXPO_PUBLIC_API_BASE_URL (gco-portfolio#98).';

describe('the API base URL check, executed as GitHub runs it', () => {
  it('rows 1–2 — with the variable unset there is nothing to verify, and it says so', async () => {
    const apk = await apkWith(bundleWithoutValue());
    const run = await runStep(stepNamed(API_URL_CHECK_STEP), { APK_PATH: apk });
    expect(run.status).toBe(0);
    expect(commandLines(run.stdout, 'error')).toEqual([]);
    expect(run.stdout).toBe(
      'Neither EXPO_PUBLIC_API_ORIGIN nor EXPO_PUBLIC_API_BASE_URL is set (no api-origin or ' +
        'api-base-url input), so there is no value to look for.\n',
    );
  });

  it('api-origin — passes when the bundle carries the origin', async () => {
    const origin = 'https://staging.example.test';
    const apk = await apkWith(Buffer.concat([Buffer.from(`var o="${origin}";\n`), TRAILING]));
    const run = await runStep(stepNamed(API_URL_CHECK_STEP), {
      APK_PATH: apk,
      EXPO_PUBLIC_API_ORIGIN: origin,
    });
    expect(commandLines(run.stdout, 'error')).toEqual([]);
    expect(run.stdout).toBe(`assets/index.android.bundle carries ${origin}.\n`);
    expect(run.status).toBe(0);
  });

  it('api-origin — fails before the emulator when the bundle does not carry it', async () => {
    const origin = 'https://staging.example.test';
    const apk = await apkWith(bundleWithoutValue());
    const run = await runStep(stepNamed(API_URL_CHECK_STEP), {
      APK_PATH: apk,
      EXPO_PUBLIC_API_ORIGIN: origin,
    });
    expect(run.status).toBe(1);
    expect(commandLines(run.stdout, 'error')).toEqual([
      `::error::EXPO_PUBLIC_API_ORIGIN is set to ${origin}, but assets/index.android.bundle in ` +
        'the APK does not contain it, so the app was not built against it. Check that the app ' +
        'reads EXPO_PUBLIC_API_ORIGIN (gco-portfolio#98).',
    ]);
  });

  it('row 3 — passes when the bundle carries the value, with a megabyte after it', async () => {
    const apk = await apkWith(bundleWithValue());
    const run = await runStep(stepNamed(API_URL_CHECK_STEP), {
      APK_PATH: apk,
      EXPO_PUBLIC_API_BASE_URL: VALUE,
    });
    expect(commandLines(run.stdout, 'error')).toEqual([]);
    expect(run.stdout).toBe(`assets/index.android.bundle carries ${VALUE}.\n`);
    expect(run.status).toBe(0);
  });

  it('row 4 — fails before the emulator when the bundle does not carry it', async () => {
    const apk = await apkWith(bundleWithoutValue());
    const run = await runStep(stepNamed(API_URL_CHECK_STEP), {
      APK_PATH: apk,
      EXPO_PUBLIC_API_BASE_URL: VALUE,
    });
    expect(run.status).toBe(1);
    expect(commandLines(run.stdout, 'error')).toEqual([MISSING]);
  });

  it('row 4 — a near-miss host is not the value: the dots match only dots', async () => {
    // Every accepted value carries dots. Read as a regular expression, each would match any
    // byte, so a bundle holding a host one character off would pass. The check is literal.
    const nearMiss = VALUE.replace('staging.example', 'stagingXexample');
    expect(nearMiss).not.toBe(VALUE);
    const apk = await apkWith(Buffer.concat([Buffer.from(`var a="${nearMiss}";\n`), TRAILING]));
    const run = await runStep(stepNamed(API_URL_CHECK_STEP), {
      APK_PATH: apk,
      EXPO_PUBLIC_API_BASE_URL: VALUE,
    });
    expect(run.status).toBe(1);
    expect(commandLines(run.stdout, 'error')).toEqual([MISSING]);
  });

  it('the fixture is shaped to break a pipe into grep -q, so row 3 means something', async () => {
    // Non-vacuity control: the form this step must never take reports "not found" on this
    // very fixture. If the fixture shrank below a pipe buffer, this would go green-for-the-
    // wrong-reason first, here, rather than silently in row 3.
    const apk = await apkWith(bundleWithValue());
    const piped =
      'unzip -p "$APK_PATH" "$BUNDLE_ENTRY" | grep -a -q -F -- "$EXPO_PUBLIC_API_BASE_URL"\n';
    const run = await runStep(
      stepNamed(API_URL_CHECK_STEP),
      { APK_PATH: apk, EXPO_PUBLIC_API_BASE_URL: VALUE },
      piped,
    );
    expect(run.status).not.toBe(0);
  });
});

// ─── i18n catalogs and the build mode (gco-portfolio#158) ─────────────────────
//
// WHAT IS GUARDED. An app with the i18n machinery keeps its compiled catalogs out of git:
// `gco-i18n sync` (the app's `i18n:sync` script) writes them, and the generated `catalogs.ts`
// requires them. This job builds with `expo prebuild` and Gradle directly, through no package
// script, so nothing ran the sync and the build had no catalog to bundle. The same generated
// file leaves the pseudo-locales (`en-XA`, `ar-XB`) out only when `EXPO_PUBLIC_APP_ENV` is
// `production` at bundling time, and the variable was never set here, so an APK that did
// build was a development-mode one. Both are build inputs like the API base URL above.

const SYNC_STEP = 'Sync i18n catalogs';
const SYNC_COMMAND = 'pnpm run --if-present i18n:sync';
/** A command that reads the app's source or config: the Expo CLI or the Gradle build. */
const READS_THE_APP = /\bexpo\b|\bgradlew\b/;

/** Names of the steps that set or name `EXPO_PUBLIC_APP_ENV`, in `env:`, `run:` or `with.script`. */
function stepsNamingTheMode(steps: readonly Step[]): string[] {
  return steps
    .filter(
      (step) =>
        Object.keys(step.env ?? {}).includes('EXPO_PUBLIC_APP_ENV') ||
        (step.run ?? '').includes('EXPO_PUBLIC_APP_ENV') ||
        (step.with?.script ?? '').includes('EXPO_PUBLIC_APP_ENV'),
    )
    .map((step) => step.name ?? '(unnamed step)');
}

/**
 * What `stepsNamingTheMode` must refuse: one step per place the predicate reads, among
 * steps that do none of it. A step-level `env:` is the shape that would leave the other
 * reader of the job's value in a different mode.
 */
const MODE_NAMING_STEPS: readonly Step[] = [
  { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
  {
    name: 'Prebuild, with its own mode',
    env: { EXPO_PUBLIC_APP_ENV: 'development' },
    run: 'pnpm exec expo prebuild --platform android',
  },
  {
    name: 'Build release APK, writing the mode',
    run: 'echo "EXPO_PUBLIC_APP_ENV=staging" >> "$GITHUB_ENV"\n./gradlew assembleRelease',
  },
  {
    name: 'Run Maestro flows, exporting the mode',
    uses: 'reactivecircus/android-emulator-runner@v2',
    with: { script: 'export EXPO_PUBLIC_APP_ENV=development; maestro test .maestro' },
  },
  { name: 'Upload Maestro report', uses: 'actions/upload-artifact@v4' },
];

describe('gco-mobile-e2e-android — the APK is built from synced catalogs, in production mode', () => {
  it("runs the app's own i18n:sync script, when it has one, in the component directory", () => {
    const sync = stepNamed(SYNC_STEP);
    expect((sync.run ?? '').trim()).toBe(SYNC_COMMAND);
    expect(sync['working-directory']).toBe('${{ inputs.component-path }}');
  });

  it('syncs after the install and before the first command that reads the app', () => {
    const steps = job.steps ?? [];
    const syncAt = steps.findIndex((step) => step.name === SYNC_STEP);
    const installAt = steps.findIndex((step) => (step.run ?? '').includes('pnpm install'));
    const firstReaderAt = steps.findIndex(
      (step) => step.name !== SYNC_STEP && READS_THE_APP.test(step.run ?? ''),
    );

    expect(syncAt, `no "${SYNC_STEP}" step`).toBeGreaterThanOrEqual(0);
    expect(installAt, 'no install step found').toBeGreaterThanOrEqual(0);
    expect(firstReaderAt, 'no expo or gradlew command found').toBeGreaterThanOrEqual(0);
    expect(steps[firstReaderAt]?.run, 'the first reader is expected to be the prebuild').toContain(
      'expo prebuild',
    );
    expect(syncAt, 'gco-i18n is installed by the install step').toBeGreaterThan(installAt);
    expect(
      syncAt,
      'prebuild evaluates app.config.ts and Gradle bundles catalogs.ts: both need the sync first',
    ).toBeLessThan(firstReaderAt);
  });

  it('builds in production mode, set once for the whole job', () => {
    // Job-level, so `expo prebuild` and the Gradle bundling task read the same value. A
    // step-level value on one of them alone would leave the other in development mode.
    expect(job.env?.['EXPO_PUBLIC_APP_ENV']).toBe('production');

    expect(stepsNamingTheMode(job.steps ?? [])).toEqual([]);
  });

  it('NEGATIVE: a step that sets or names the mode is named, wherever it does so', () => {
    expect(stepsNamingTheMode(MODE_NAMING_STEPS)).toEqual([
      'Prebuild, with its own mode',
      'Build release APK, writing the mode',
      'Run Maestro flows, exporting the mode',
    ]);
  });
});

// The guard runs the step's script under bash with `-eo pipefail`; the lane runs it under
// `bash -e`. The script holds no pipeline, so the two agree for it.
describe('the Sync step, executed', () => {
  async function component(scripts: Record<string, string>): Promise<string> {
    runCount += 1;
    const dir = path.join(scratch, `component-${runCount}`);
    await mkdir(dir);
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: `component-${runCount}`, private: true, scripts }),
    );
    return dir;
  }

  it('runs the script of an app that has one', async () => {
    const dir = await component({ 'i18n:sync': 'node -e "console.log(\'gco-sync-ran\')"' });
    const run = await runStep(stepNamed(SYNC_STEP), {}, undefined, dir);
    expect(run.stdout).toContain('gco-sync-ran');
    expect(run.status).toBe(0);
  });

  it('fails the job when that script fails', async () => {
    const dir = await component({ 'i18n:sync': 'node -e "process.exit(3)"' });
    const run = await runStep(stepNamed(SYNC_STEP), {}, undefined, dir);
    // pnpm hands back the script's own exit code (read on 11.1.2, the repo's pin, and on
    // 11.27.1), so the job fails with what the app's script said, not with a generic 1.
    expect(run.status).toBe(3);
  });

  it('does nothing, and passes, for an app with no such script', async () => {
    const dir = await component({ build: 'node -e "console.log(\'gco-build-ran\')"' });
    const run = await runStep(stepNamed(SYNC_STEP), {}, undefined, dir);
    expect(run.stdout).not.toContain('gco-build-ran');
    expect(run.status).toBe(0);
  });
});
