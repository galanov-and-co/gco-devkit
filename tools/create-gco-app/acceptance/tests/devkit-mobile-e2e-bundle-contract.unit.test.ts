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

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-mobile-e2e-android.yml');

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  /** `with:` inputs. Only the emulator runner's `script` and the upload's `path` matter here. */
  with?: { script?: string; path?: string };
}

interface Job {
  env?: Record<string, string>;
  steps?: Step[];
}

let job: Job;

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
    const verifyAt = steps.findIndex((step) =>
      (step.run ?? '').includes('index.android.bundle'),
    );
    const emulatorAt = steps.findIndex((step) =>
      (step.uses ?? '').startsWith('reactivecircus/android-emulator-runner@'),
    );

    expect(verifyAt, 'no step checks the APK for index.android.bundle').toBeGreaterThanOrEqual(0);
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
    const collect = (job.steps ?? []).find((step) =>
      (step.run ?? '').includes('.maestro/tests'),
    );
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
