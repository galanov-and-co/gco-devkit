/**
 * The script-presence guard in the reusable frontend workflow, executed.
 *
 * One step carries it: the built-output tests (`test:build`), which the frontend
 * template declares. A project scaffolded before the script existed receives the
 * step when the moving `v1` tag moves, and `pnpm run` on a missing script exits 1,
 * so the step skips there with a named reason and hands over everywhere else.
 *
 * Four pseudo-locale steps carried the same guard for scripts only gco-iam and
 * nightale declared. Neither does now (`frontend/package.json` at gco-iam
 * `a583d7f557c9`, `frontend/nightale/package.json` at nightale `3e61e9350c77`),
 * and the steps are gone. `REMOVED` holds their names so they do not come back.
 * Pseudo-locale checking is `gco-i18n check` and the `enable-pseudo-scan` input.
 *
 * Why the guard is executed here:
 *
 *  - **Nothing else covers it.** The acceptance suite's CI classifier buckets a
 *    step whose body opens with `if [` as `infra`, so the check that every
 *    project-script step names a real script does not reach the `pnpm run …`
 *    inside it.
 *  - **Location.** The guard reads `./package.json`, so it is the check it claims
 *    to be only where its working directory is the frontend component. At the
 *    repository root it finds no script and skips for every consumer. The
 *    resolved working directory is asserted.
 *
 * Each guard is extracted from the workflow rather than restated.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { renderTemplate } from '../../src/engine/template.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';
import { HEAVY_CI_GATE } from '../harness/heavy-ci-gate.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-website-ci.yml');

/** Where each guard runs. `${{ inputs.website-path }}`, or the guard is inert. */
const REQUIRED_WORKING_DIRECTORY = '${{ inputs.website-path }}';

/**
 * The guarded steps, and what each one's skip message must name. A guard that
 * skipped with a generic message would read in a CI log like a check that ran
 * and found nothing.
 */
const GUARDED_STEPS = [
  {
    step: 'Built-output tests',
    script: 'test:build',
    skipPhrase: 'scaffolded before the built-output tests',
  },
] as const;

/** The four steps that left, and the scripts they ran. None may return, in a step or a comment. */
const REMOVED = [
  'Pseudo-locale catalog drift check',
  'Pseudo-locale gate status',
  'Pseudo-locale leak sweep',
  'Pseudo-locale string coverage',
  'i18n:pseudo:check',
  'i18n:pseudo:status',
  'i18n:leak-sweep',
  'i18n:string-coverage',
] as const;

/** The one `Pseudo-locale …` step left: a `uses:` of the `pseudo-scan` action, with no guard to run. */
const PSEUDO_SCAN_STEP = 'Pseudo-locale scan of the production upload';

/** The website template's `package.json`, rendered as a scaffold renders it. */
async function renderedFrontendScripts(): Promise<Record<string, string>> {
  const rendered = await renderTemplate(
    path.join(PACKAGE_ROOT, 'templates/components/website/package.json.eta'),
    {
      projectName: 'fixture',
      org: 'fixture-org',
      orgRepo: 'fixture-org/fixture',
      domain: 'fixture.dev',
      componentName: 'main',
      componentPath: 'website/main',
      components: [{ name: 'main', type: 'website', path: 'website/main' }],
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
 * The runner's shell for a `run:` with no `shell:` key, as this workflow's are,
 * minus the `{0}` script path: `bash -e {0}`. It sets no `pipefail`, which is what
 * `shell: bash` adds (`bash --noprofile --norc -eo pipefail {0}`).
 */
const STEP_SHELL = ['bash', '-e', '-c'] as const;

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

const PSEUDO_STEP_NAME = /^Pseudo-locale\b/;

/**
 * The guard itself, as the body's first line: whatever a step is named, a body
 * opening with the script-presence test is a guarded step, and one missing from
 * `GUARDED_STEPS` is executed by nothing. The captured group is the script.
 *
 * **The residual bound:** this matches ONE spelling of the guard, byte for byte.
 * A guard written any other way — `test` for `[`, double quotes inside `node -p`,
 * a `scripts?.` chain, a leading comment line — is invisible here.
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

  it('names none of the four removed steps or their scripts, comments included', async () => {
    const text = await readFile(WORKFLOW, 'utf-8');

    // Denominator: the file read is the workflow, not an empty string.
    expect(text).toContain('Built-output tests');
    expect(REMOVED.filter((name) => text.includes(name))).toEqual([]);
  });

  it('keeps one `Pseudo-locale …` step, the scan action, with no `run:` body', async () => {
    const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
    const named = Object.values(doc.jobs)
      .flatMap((body) => body.steps ?? [])
      .filter((step) => PSEUDO_STEP_NAME.test(step.name ?? ''));

    expect(named.map((step) => step.name)).toEqual([PSEUDO_SCAN_STEP]);
    expect(named[0]!.run).toBeUndefined();
    expect(named[0]!.uses ?? '').toMatch(/\/\.github\/actions\/pseudo-scan@/);
  });

  it('hands over to a script whose name the website template declares', async () => {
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

    it('reads 0 when the script is piped through `tee` (control on the shell)', async () => {
      // A control on the harness, not the workflow: the runner's shell sets no
      // `pipefail`, so a body that piped the failing script would pass in CI,
      // which is why no step of the workflow pipes a script whose status is the
      // step's. Were the body run here under `pipefail`, this would read 3 and
      // the case above would accept a step that swallows the script's failure
      // in CI.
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
      expect(result.status).toBe(0);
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
      // The owning job's one allowed condition is the heavy-CI gate alone (gco-portfolio#236): it decides whether
      // the suite runs at all, never whether this step does when the suite runs.
      expect(
        found!.jobBody.if ?? HEAVY_CI_GATE,
        `${found!.job}, the job running ${step}, carries a condition`,
      ).toBe(HEAVY_CI_GATE);
      expect(
        Object.keys(found!.jobBody),
        `${found!.job}, the job running ${step}, may fail without failing CI`,
      ).not.toContain('continue-on-error');
    });
  },
);

describe.each(GUARDED_STEPS)('the template’s own `$step` step', ({ step, script }) => {
  it('HANDS OVER on the project the website template scaffolds now', async () => {
    const scripts = await renderedFrontendScripts();
    expect(scripts, `the website template no longer declares \`${script}\``).toHaveProperty([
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
 * The pseudo scan reads the component's built output, so its job has to download
 * the build, and the same one every other artifact gate graded.
 *
 * The artifact name, the set every other dist-consuming job downloads, and the
 * order of the job's own steps are read from the workflow.
 */
describe('the downloaded dist artifact, and the steps that read it', () => {
  const DIST_ARTIFACT = 'website-dist-${{ needs.setup.outputs.artifact-suffix }}';

  interface DownloadStep {
    name?: string;
    uses?: string;
    run?: string;
    if?: string;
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

  it('the scan lands after the download, and after every tree lint', async () => {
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

    const readers = steps
      .filter((step) => (step.uses ?? '').includes('/.github/actions/pseudo-scan@'))
      .map((step) => step.name ?? '');
    // Denominator: a rule that recognised no reader would make the loop below vacuous.
    expect(
      readers,
      'no `pseudo-scan` action step in lint_checks — the scan moved, and this ordering ' +
        'no longer reaches it',
    ).toEqual([PSEUDO_SCAN_STEP]);

    // The download has one reader here, so it runs exactly when that reader does.
    const scan = steps.find((step) => step.name === PSEUDO_SCAN_STEP);
    expect(scan?.if).toBe('inputs.enable-pseudo-scan');
    expect(steps[download]?.if).toBe(scan?.if);

    for (const reader of readers) {
      expect(
        names.indexOf(reader),
        `\`${reader}\` reads dist/ and must run after it is downloaded`,
      ).toBeGreaterThan(download);
    }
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
  it('follows the `Build Website` step in the same job', async () => {
    const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
    const owners = Object.entries(doc.jobs).filter(([, body]) =>
      (body.steps ?? []).some((step) => step.name === 'Built-output tests'),
    );
    expect(owners.map(([job]) => job)).toEqual(['build_website']);
    const steps = owners[0]![1].steps ?? [];
    const names = steps.map((step) => step.name);
    const build = names.indexOf('Build Website');
    expect(build, 'build_website has no `Build Website` step').toBeGreaterThanOrEqual(0);
    expect(steps[build]!.uses ?? '').toMatch(/\/\.github\/actions\/build-website@/);
    expect(names.indexOf('Built-output tests')).toBeGreaterThan(build);
  });
});
