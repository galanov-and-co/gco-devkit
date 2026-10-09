/**
 * The FIRST no-op layer of the guarded CI steps — the one in the reusable
 * workflow — demonstrated rather than reasoned about.
 *
 * Five steps carry it, with two polarities (`template` in `GUARDED_STEPS`):
 *
 *  - **Retired from the template, kept in the workflow for `v1` consumers:** the
 *    catalog drift check, the two dist sweeps and the gate status report. The
 *    frontend template no longer declares their scripts: pseudo-locale checking
 *    moved to `gco-i18n check` and the `enable-pseudo-scan` input. The steps stay
 *    because gco-iam and nightale declare all four scripts and run them at `@v1`
 *    (phase-11-scaffolder.md step 17, phase-10-gates.md "Consumer impact"); they
 *    leave with nightale's own i18n migration.
 *  - **Declared by the template:** the built-output tests (`test:build`,
 *    decisions.md PD-111 gap 6), which every new scaffold runs.
 *
 * So each step answers to two kinds of project, and both are pinned:
 *
 *  1. **The consumers that run it.** Each retired step hands over to the script
 *     name gco-iam's `frontend/package.json` and nightale's
 *     `frontend/nightale/package.json` declare, at the SHAs the plan's step 1.3
 *     recorded (`CONSUMERS`). Those repositories are not readable from here, so
 *     the names are written down with their provenance; a step renamed away from
 *     them stops running in the products it exists for.
 *  2. **A project scaffolded now.** A retired step must SKIP on the template's
 *     own rendered `package.json` (`pnpm run` on a missing script exits 1, so
 *     every new scaffold would go red); a declared step must HAND OVER on it, or
 *     the template ships a check its CI never runs.
 *
 * Two more properties make the guards worth executing rather than reading:
 *
 *  - **Nothing else covers them.** The acceptance suite's §2 mapping check
 *    buckets these steps `infra` (their bodies open with a shell guard), so the
 *    check that every project-script step names a real script does not reach
 *    the `pnpm run …` inside them.
 *  - **Location.** Each guard reads `./package.json` and each script reads the
 *    component's own tree, so a step is the check it claims to be only where its
 *    working directory is the frontend component. Move it to a job with no
 *    `defaults.run.working-directory` and it inspects the REPOSITORY ROOT, finds
 *    no script, prints SKIPPED and exits 0 for every consumer, forever — with
 *    the step's own body unchanged. The owning job's resolved working directory
 *    is asserted.
 *
 * Each guard is extracted from the workflow rather than restated, so a test that
 * passes cannot be describing a step the workflow no longer has.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { renderTemplate } from '../../src/engine/template.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-frontend-ci.yml');

/** Where each guard runs. `${{ inputs.frontend-path }}`, or the guard is inert. */
const REQUIRED_WORKING_DIRECTORY = '${{ inputs.frontend-path }}';

/**
 * The guarded steps, and what each one's skip message must name.
 *
 * The `skipPhrase` is not decoration: a guard that skipped with a generic
 * message would be indistinguishable in a CI log from the check having run and
 * found nothing, which is the whole failure mode the two-layer design exists to
 * make visible.
 *
 * `readsDist` is the consumers' fact, read off their modules at the `CONSUMERS`
 * SHAs: `scripts/i18n/leak-sweep-cli.ts` and `string-coverage-cli.ts` each hold
 * `const DIST_DIR = 'dist'`, and `pseudo-catalog-cli.ts` and
 * `pseudo-status-cli.ts` name no `dist` path, in both products. It decides which
 * of `lint_checks`' steps must run after the dist artifact is downloaded.
 * `test:build` reads `dist/` too, but in the build's own job, where the build
 * wrote it (the last describe below).
 *
 * `template` is the polarity: a `retired` step is kept for the `CONSUMERS` and
 * must skip on a fresh scaffold; a `declared` step runs the template's own script.
 */
const GUARDED_STEPS = [
  {
    step: 'Pseudo-locale catalog drift check',
    script: 'i18n:pseudo:check',
    skipPhrase: 'A `maxTier` project has none: `gco-i18n translate` writes its pseudo-locale catalogs',
    readsDist: false,
    template: 'retired',
  },
  {
    step: 'Pseudo-locale leak sweep',
    script: 'i18n:leak-sweep',
    skipPhrase: 'A `maxTier` project has none: the `enable-pseudo-scan` input runs `gco-i18n pseudo-scan`',
    readsDist: true,
    template: 'retired',
  },
  {
    step: 'Pseudo-locale string coverage',
    script: 'i18n:string-coverage',
    skipPhrase: 'A `maxTier` project has none: the root `e2e/i18n-sweep.e2e.test.ts` checks',
    readsDist: true,
    template: 'retired',
  },
  {
    step: 'Pseudo-locale gate status',
    script: 'i18n:pseudo:status',
    skipPhrase: "A `maxTier` project has none: `gco-doctor`'s `i18n` rule reports a pseudo-locale sweep or scan",
    readsDist: false,
    template: 'retired',
  },
  // Not a pseudo-locale step: it reads the build's output (`dist/`) in the build job itself.
  {
    step: 'Built-output tests',
    script: 'test:build',
    skipPhrase: 'scaffolded before the built-output tests',
    readsDist: false,
    template: 'declared',
  },
] as const;

const RETIRED_STEPS = GUARDED_STEPS.filter((entry) => entry.template === 'retired');
const DECLARED_STEPS = GUARDED_STEPS.filter((entry) => entry.template === 'declared');

/**
 * The products that still run the guarded steps, and the pseudo-locale scripts
 * each declares, as `git show <sha>:<path>` printed them (plan step 1.3's SHAs,
 * results.md "1.3 origin/main SHAs"). Only the scripts the steps can hand over
 * to are listed; both products declare others (`i18n:compile`, `i18n:pseudo`).
 */
const CONSUMERS = [
  {
    product: 'gco-iam',
    sha: '1016ae2b8caa',
    manifest: 'frontend/package.json',
    scripts: ['i18n:pseudo:check', 'i18n:leak-sweep', 'i18n:string-coverage', 'i18n:pseudo:status'],
  },
  {
    product: 'nightale',
    sha: '8ef217f4487d',
    manifest: 'frontend/nightale/package.json',
    scripts: ['i18n:pseudo:check', 'i18n:leak-sweep', 'i18n:string-coverage', 'i18n:pseudo:status'],
  },
] as const;

/** The frontend template's `package.json`, rendered as a scaffold renders it. */
async function renderedFrontendScripts(): Promise<Record<string, string>> {
  const rendered = await renderTemplate(
    path.join(PACKAGE_ROOT, 'templates/components/frontend/package.json.eta'),
    {
      projectName: 'fixture',
      org: 'fixture-org',
      orgRepo: 'fixture-org/fixture',
      domain: 'fixture.dev',
      componentName: 'main',
      componentPath: 'frontend/main',
      components: [{ name: 'main', type: 'frontend', path: 'frontend/main' }],
    },
  );
  return (JSON.parse(rendered) as { scripts: Record<string, string> }).scripts;
}

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
  if?: unknown;
  'continue-on-error'?: unknown;
  'working-directory'?: string;
}

interface WorkflowJob {
  if?: unknown;
  'continue-on-error'?: unknown;
  defaults?: { run?: { 'working-directory'?: string } };
  steps?: WorkflowStep[];
}

interface WorkflowShape {
  jobs: Record<string, WorkflowJob>;
}

/** Every job carrying the step, with the working directory that step resolves to. */
async function findGuard(stepName: string): Promise<
  {
    job: string;
    run: string;
    workingDirectory: string | undefined;
    step: WorkflowStep;
    jobBody: WorkflowJob;
  }[]
> {
  const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
  return Object.entries(doc.jobs).flatMap(([job, body]) =>
    (body.steps ?? [])
      .filter((step) => step.name === stepName && step.run !== undefined)
      .map((step) => ({
        job,
        run: step.run!,
        // A step-level `working-directory` wins over the job default; neither
        // present means the repository root.
        workingDirectory: step['working-directory'] ?? body.defaults?.run?.['working-directory'],
        step,
        jobBody: body,
      })),
  );
}

async function readGuard(stepName: string): Promise<string> {
  const found = await findGuard(stepName);
  if (found.length === 0) {
    throw new Error(
      `${WORKFLOW} has no \`${stepName}\` step with a \`run:\` body — that check is unwired`,
    );
  }
  return found[0]!.run;
}

const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A project directory carrying just the `package.json` a guard inspects. */
async function makeProject(scripts: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-guard-'));
  created.push(dir);
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts }, null, 2),
    'utf-8',
  );
  return dir;
}

/**
 * GitHub's default `run:` shell on Linux, minus the `{0}` script path. The
 * workflow sets no `shell:`, so this is what CI runs each body under; `sh -e`
 * would differ on `pipefail` and read a piped script (`| tee`) as swallowed.
 */
const STEP_SHELL = ['bash', '--noprofile', '--norc', '-eo', 'pipefail', '-c'] as const;

/**
 * Run a guard with `pnpm` stubbed by a recorder, so the assertion is on what the
 * guard DECIDED — skip, or hand over to the script — without needing an
 * installed project. `pnpmExit` is the status the stubbed script returns, so a
 * failing script can be shown to fail the step. `edit` rewrites the body before
 * it runs, for controls on the harness itself.
 */
async function runGuard(
  stepName: string,
  cwd: string,
  pnpmExit = 0,
  edit: (body: string) => string = (body) => body,
): Promise<{ status: number; out: string; ranPnpm: boolean }> {
  await writeFile(
    path.join(cwd, 'pnpm'),
    `#!/bin/sh\necho "PNPM-INVOKED $*"\nexit ${pnpmExit}\n`,
    { mode: 0o755 },
  );
  const [shell, ...flags] = STEP_SHELL;
  const result = spawnSync(shell, [...flags, edit(await readGuard(stepName))], {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${cwd}:${process.env['PATH'] ?? ''}` },
  });
  const out = `${result.stdout}${result.stderr}`;
  return { status: result.status ?? -1, out, ranPnpm: out.includes('PNPM-INVOKED') };
}

/**
 * The arity, derived rather than declared. A pseudo-locale step added to the
 * workflow and not added to `GUARDED_STEPS` is executed by nothing, and the
 * table above would still read as complete — the stale-enumeration failure, in
 * the one file whose value is that each guard was actually run.
 *
 * **Derived from the step NAME, not from the invocation.** An earlier version
 * matched `pnpm run (i18n:…)` in the `run:` body, which made the derivation blind
 * to the same step invoked as `pnpm i18n:x`, through `pnpm exec`, or under a
 * script name outside the `i18n:` namespace — and blind on BOTH sides at once, so
 * the equality still read as complete. Every one of these steps is named
 * `Pseudo-locale …`, which no invocation spelling can change.
 *
 * **The residual bound, stated rather than left to be discovered:** a
 * pseudo-locale step named something that does not begin with `Pseudo-locale` is
 * still invisible here. That is a naming convention this file now enforces for
 * the ones that exist, not a property it can prove of a step nobody named.
 */
const PSEUDO_STEP_NAME = /^Pseudo-locale\b/;

/**
 * The guard itself, as the body's first line: whatever a step is named, a body
 * opening with the script-presence test is a guarded step, and one missing from
 * `GUARDED_STEPS` is executed by nothing. The captured group is the script.
 *
 * **The residual bound:** this matches ONE spelling of the guard, byte for byte.
 * A guard written any other way — `test` for `[`, double quotes inside `node -p`,
 * a `scripts?.` chain, a leading comment line — is invisible here; a step so
 * guarded is still seen only if it is a `Pseudo-locale …` step, by the name
 * derivation above. That is a spelling
 * this file enforces for the guards that exist, not a property it can prove of a
 * guard written differently.
 */
const GUARD_OPENING =
  /^if \[ "\$\(node -p "!!\(require\('\.\/package\.json'\)\.scripts \|\| \{\}\)\['([^']+)'\]"\)" != "true" \]; then$/;

describe('the guarded-step table covers every guarded step in the workflow', () => {
  it('registers every step whose body opens with the script-presence guard, both ways', async () => {
    const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
    const guarded = Object.values(doc.jobs)
      .flatMap((body) => body.steps ?? [])
      .flatMap((step) => {
        const script = GUARD_OPENING.exec((step.run ?? '').split('\n')[0] ?? '')?.[1];
        return script === undefined ? [] : [`${step.name ?? ''} -> ${script}`];
      });

    // Denominator: the shape must match the registered guards, or a drifted
    // regex would read as "no guarded steps" and the equality below as complete.
    expect(guarded.length, 'no step body opens with the script-presence guard').toBeGreaterThan(0);
    expect(
      new Set(guarded),
      'a step guarded on a script is not in `GUARDED_STEPS` — so nothing executes its guard — ' +
        'or a registered one is gone from the workflow or guards another script',
    ).toEqual(new Set(GUARDED_STEPS.map((entry) => `${entry.step} -> ${entry.script}`)));
  });

  it('registers every `Pseudo-locale …` step', async () => {
    const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
    const named = Object.values(doc.jobs)
      .flatMap((body) => body.steps ?? [])
      .filter((step) => step.run !== undefined && PSEUDO_STEP_NAME.test(step.name ?? ''))
      .map((step) => step.name!);

    // Denominator: a walk that found nothing would satisfy any equality below
    // that was written the wrong way round.
    expect(
      named.length,
      'no `Pseudo-locale …` step with a `run:` body in the workflow — the naming convention this ' +
        'derivation rests on has changed, and it can no longer see any of them',
    ).toBeGreaterThan(0);
    expect(
      new Set(named),
      'a `Pseudo-locale …` step exists in the workflow that `GUARDED_STEPS` does not register — ' +
        'so nothing executes its guard — or a registered one is gone from the workflow',
    ).toEqual(
      new Set(GUARDED_STEPS.map((entry) => entry.step).filter((step) => PSEUDO_STEP_NAME.test(step))),
    );
  });

  it('hands over to a script whose name the frontend template declares', async () => {
    // The second half of the pairing: the step names above are matched to the
    // scripts they invoke, so a step registered under the right NAME but wired
    // to a script that does not exist still fails. Read from the guard body
    // rather than assumed, and tolerant of the invocation spelling.
    for (const entry of GUARDED_STEPS) {
      const body = await readGuard(entry.step);
      expect(
        new RegExp(`pnpm (?:run |exec )?${entry.script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(
          body,
        ),
        `${entry.step} does not invoke \`${entry.script}\` in any spelling`,
      ).toBe(true);
    }
    expect(GUARDED_STEPS.length).toBeGreaterThan(0);
  });
});

describe.each(GUARDED_STEPS)(
  'the reusable workflow’s `$step` step',
  ({ step, script, skipPhrase }) => {
    it('runs in the FRONTEND directory, in exactly one job', async () => {
      // The guard reads `./package.json` and the check reads the component's own
      // tree, so the step is only the check it claims to be if its working
      // directory is the frontend component. Move it to a job with no
      // `defaults.run.working-directory` and it inspects the REPOSITORY ROOT
      // package.json, finds no script, prints SKIPPED and exits 0 — for every
      // consumer, forever, with the job green. Nothing else would report that:
      // the guard's own body is unchanged, so a body-only assertion passes.
      const found = await findGuard(step);

      expect(found.map((entry) => entry.job)).toHaveLength(1);
      expect(found[0]!.workingDirectory, `${step} runs in ${found[0]!.job}`).toBe(
        REQUIRED_WORKING_DIRECTORY,
      );
    });

    it('runs the script it guards', async () => {
      expect(await readGuard(step)).toContain(`pnpm run ${script}`);
    });

    it('NO-OPS with a named reason on a project scaffolded before this plan', async () => {
      // No such script — the shape of a repository scaffolded before the script
      // existed, when the `v1` tag moves. `pnpm run <missing>` exits 1, so a
      // guard that let this through would redden every one of them.
      const result = await runGuard(step, await makeProject({ build: 'astro build' }));

      expect(result.status).toBe(0);
      expect(result.ranPnpm).toBe(false);
      expect(result.out).toContain('SKIPPED');
      expect(result.out).toContain(skipPhrase);
    });

    it('HANDS OVER to the script on a project that declares it', async () => {
      const result = await runGuard(step, await makeProject({ [script]: 'tsx some-cli.ts' }));

      expect(result.status).toBe(0);
      expect(result.ranPnpm).toBe(true);
      expect(result.out).toContain(`run ${script}`);
      // Positive control on the negative above: the skip message must be absent
      // here, or "SKIPPED" would be an assertion about nothing.
      expect(result.out).not.toContain('SKIPPED');
    });

    it('FAILS with the script’s own status when the script fails', async () => {
      // The HANDS OVER case above stubs a passing script, so it cannot tell a step
      // that reports the script's result from one that swallows it (`|| true`).
      // A distinctive status (not 1, which `pnpm run <missing>` also returns)
      // shows the step's exit IS the script's.
      const result = await runGuard(step, await makeProject({ [script]: 'tsx some-cli.ts' }), 3);

      expect(result.ranPnpm).toBe(true);
      expect(result.status).toBe(3);
    });

    it('still fails when the script is piped through `tee` (control on the shell)', async () => {
      // A control on the harness, not the workflow: piping the script's output
      // is a legitimate edit, and under GitHub's `pipefail` it still fails the
      // step. Were the body run under a shell without it, this would read 0 and
      // the case above would reject a step that is correct in CI.
      const result = await runGuard(
        step,
        await makeProject({ [script]: 'tsx some-cli.ts' }),
        3,
        (body) => {
          const piped = body.replace(`pnpm run ${script}\n`, `pnpm run ${script} | tee guard.log\n`);
          expect(piped, 'the body no longer ends its hand-over line as expected').not.toBe(body);
          return piped;
        },
      );

      expect(result.ranPnpm).toBe(true);
      expect(result.status).toBe(3);
    });

    it('is neither conditional nor allowed to fail', async () => {
      // A body that fails correctly is still no gate if the step never runs
      // (`if:`) or its failure is ignored (`continue-on-error`): the job stays
      // green and nothing that executes the body can see it. Asserted on the
      // step's own keys and on the owning job's, where either key does the same.
      const [found] = await findGuard(step);

      expect(found, `${step} is gone from the workflow`).toBeDefined();
      expect(Object.keys(found!.step), `${step} carries a condition`).not.toContain('if');
      expect(Object.keys(found!.step), `${step} may fail without failing CI`).not.toContain(
        'continue-on-error',
      );
      expect(
        Object.keys(found!.jobBody),
        `${found!.job}, the job running ${step}, carries a condition`,
      ).not.toContain('if');
      expect(
        Object.keys(found!.jobBody),
        `${found!.job}, the job running ${step}, may fail without failing CI`,
      ).not.toContain('continue-on-error');
    });
  },
);

describe.each(RETIRED_STEPS)(
  'the `$step` step, retired from the template and kept for v1 consumers',
  ({ step, script, skipPhrase }) => {
    it('runs the script gco-iam and nightale declare at the recorded SHAs', () => {
      for (const consumer of CONSUMERS) {
        expect(
          consumer.scripts,
          `${consumer.product}@${consumer.sha} ${consumer.manifest} declares no \`${script}\` — ` +
            `${step} would run nothing in the product it is kept for`,
        ).toContain(script);
      }
    });

    it('SKIPS on the project the frontend template scaffolds now', async () => {
      const scripts = await renderedFrontendScripts();
      // Denominator: a render that produced no scripts would make the skip
      // below a statement about an empty manifest, not about the template.
      expect(scripts['build'], 'the rendered template declares no `build`').toBeDefined();
      expect(Object.keys(scripts).length).toBeGreaterThan(10);
      expect(scripts, `the frontend template declares \`${script}\` again`).not.toHaveProperty([
        script,
      ]);

      const result = await runGuard(step, await makeProject(scripts));
      expect(result.status).toBe(0);
      expect(result.ranPnpm).toBe(false);
      expect(result.out).toContain('SKIPPED');
      expect(result.out).toContain(skipPhrase);
    });
  },
);

describe.each(DECLARED_STEPS)('the template’s own `$step` step', ({ step, script }) => {
  it('HANDS OVER on the project the frontend template scaffolds now', async () => {
    const scripts = await renderedFrontendScripts();
    expect(scripts, `the frontend template no longer declares \`${script}\``).toHaveProperty([
      script,
    ]);

    const result = await runGuard(step, await makeProject(scripts));
    expect(result.status).toBe(0);
    expect(result.ranPnpm).toBe(true);
    expect(result.out).toContain(`run ${script}`);
    expect(result.out).not.toContain('SKIPPED');
  });
});

/**
 * The two sweeps grade a BUILD, so their job has to have one — and it has to be
 * the same build every other artifact gate graded, or a sweep is a statement
 * about a `dist/` nobody else saw.
 *
 * The artifact name, the set every other dist-consuming job downloads, and the
 * order of the job's own steps are read from the workflow. Which steps read
 * `dist/` is `GUARDED_STEPS`' `readsDist` — the consumers' fact, since the
 * template no longer declares those scripts — plus every `uses:` step of the
 * job's own `pseudo-scan` action, which reads the component's built output.
 */
describe('the downloaded dist artifact, and the steps that read it', () => {
  const DIST_ARTIFACT = 'frontend-dist-${{ needs.setup.outputs.artifact-suffix }}';

  interface DownloadStep {
    name?: string;
    uses?: string;
    run?: string;
    with?: { name?: string; path?: string };
  }

  async function jobs(): Promise<Record<string, { steps?: DownloadStep[] }>> {
    const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as {
      jobs: Record<string, { steps?: DownloadStep[] }>;
    };
    return doc.jobs;
  }

  it('is the SAME artifact every other dist-consuming job downloads', async () => {
    const all = await jobs();
    const distDownloads = Object.entries(all).flatMap(([job, body]) =>
      (body.steps ?? [])
        .filter((step) => (step.uses ?? '').startsWith('actions/download-artifact'))
        .filter((step) => (step.with?.path ?? '').endsWith('/dist'))
        .map((step) => ({ job, artifact: step.with?.name })),
    );

    // Denominator: this is not one job's setting, it is the set every gate
    // shares. An empty or single-entry set would make the equality below vacuous.
    expect(distDownloads.length).toBeGreaterThan(1);
    expect(new Set(distDownloads.map((entry) => entry.artifact))).toEqual(
      new Set([DIST_ARTIFACT]),
    );
    expect(distDownloads.map((entry) => entry.job)).toContain('lint_checks');
  });

  it('EVERY dist-reading step lands after the download, and after every tree lint', async () => {
    // `format:check` and `lint:code` run over the tree. Materializing `dist/`
    // in front of them puts built output under gates that have never had to
    // ignore it — a failure that would look like a template defect.
    const steps = (await jobs())['lint_checks']?.steps ?? [];
    const names = steps.map((step) => step.name ?? '');
    const download = names.findIndex(
      (name, index) =>
        name === 'Download dist artifact' &&
        (steps[index]?.with?.path ?? '').endsWith('/dist'),
    );
    expect(download).toBeGreaterThanOrEqual(0);

    const readers = [
      ...GUARDED_STEPS.filter((entry) => entry.readsDist).map((entry) => entry.step),
      ...steps
        .filter((step) => (step.uses ?? '').includes('/.github/actions/pseudo-scan@'))
        .map((step) => step.name ?? ''),
    ];
    // Denominators, both kinds: the consumer sweeps and the scan action. A rule
    // that recognised neither would make the loop below vacuous.
    expect(GUARDED_STEPS.filter((entry) => entry.readsDist).length).toBeGreaterThan(0);
    expect(
      readers,
      'no `pseudo-scan` action step in lint_checks — the scan moved, and this ordering ' +
        'no longer reaches it',
    ).toContain('Pseudo-locale scan of the production upload');

    for (const reader of readers) {
      expect(
        names.indexOf(reader),
        `\`${reader}\` reads dist/ and must run after it is downloaded`,
      ).toBeGreaterThan(download);
    }
    // …and the non-readers are allowed ahead of it: the floor that keeps the
    // partition from being "everything reads dist".
    expect(GUARDED_STEPS.filter((entry) => !entry.readsDist).length).toBeGreaterThan(0);
    for (const lintStep of ['Format check', 'Code lint', 'TypeScript check']) {
      expect(names.indexOf(lintStep), `${lintStep} runs before dist is materialized`).toBeLessThan(
        download,
      );
      expect(names.indexOf(lintStep), `${lintStep} is gone from lint_checks`).toBeGreaterThanOrEqual(0);
    }
  });
});

/**
 * `test:build` reads the pages the build writes, so its step must follow the
 * build in the build's own job: before it, or in a job that never built, there
 * is no `dist/` and the tests fail on a missing directory rather than on a page.
 */
describe('the built-output tests run on the build they test', () => {
  it('follows the `Build Frontend` step in the same job', async () => {
    const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
    const owners = Object.entries(doc.jobs).filter(([, body]) =>
      (body.steps ?? []).some((step) => step.name === 'Built-output tests'),
    );
    expect(owners.map(([job]) => job)).toEqual(['build_frontend']);
    const steps = owners[0]![1].steps ?? [];
    const names = steps.map((step) => step.name);
    const build = names.indexOf('Build Frontend');
    expect(build, 'build_frontend has no `Build Frontend` step').toBeGreaterThanOrEqual(0);
    expect(steps[build]!.uses ?? '').toMatch(/\/\.github\/actions\/build-frontend@/);
    expect(names.indexOf('Built-output tests')).toBeGreaterThan(build);
  });
});
