/**
 * UNIT — the frontend production deploy grades a release tag against the
 * RELEASE-PLEASE COMPONENT, and builds the archive stem from the PACKAGE NAME.
 *
 * WHY THIS FILE EXISTS. `portfolio/rules/devops/cicd.md` §1 declares two
 * different names, from two different files:
 *
 *     release tag  = <release-please `component`>-v<version>
 *     archive name = <package.json `.name`>-<version>.tar.gz
 *
 * `gco-frontend-deploy-production.yml` conflated them. It read
 * `jq -r .name <frontend>/package.json`, split the tag on `-v`, and refused the
 * deploy unless the two were equal — then reused the TAG's half as the archive
 * stem. Both halves are wrong, and they are wrong in a way no repository can
 * configure around:
 *
 *   1. `create-gco-app` emits a frontend named `@frontend/<component>` against a
 *      release-please component of `<component>`, so on EVERY scaffolded project
 *      the equality is unsatisfiable by construction. The scaffolded caller's own
 *      `release_tag` example is `<componentName>-v1.3.0` — the component form the
 *      reusable then rejected. The same split exists outside the frontend:
 *      nightale declares `@worker/api` against the component `worker-api`.
 *   2. `gco-release-upload-artifacts.yml` names the asset from `package.json`
 *      `.name`. Deriving the stem from the tag looks for an asset the uploader
 *      never wrote whenever the two names differ.
 *
 * Measured: galanov-and-co/gco-iam#168. Run 33157831962 died at
 * `Validate Frontend Release` with "Release tag does not match frontend package
 * name" for `frontend-v2.0.0` against the package `frontend-template`, and it is
 * the only `Frontend - Deploy Production` run that repository has ever had —
 * which is why `gco-iam-frontend-production` has never existed on the Cloudflare
 * account.
 *
 * HOW THIS GUARD IS BUILT, and why it is built that way. An earlier draft
 * transcribed the tag regex and the `${TAG%-v*}` split into this file and
 * asserted against the transcription. That is a test of the transcription: the
 * whole component gate could be DELETED from the workflow and every predicate row
 * stayed green. So nothing here restates the workflow. `runValidateStep` and
 * `runPackageInfoStep` PARSE the YAML, pull the `run:` body out of the step by
 * its `id:`, and execute it as bash against an on-disk fixture — so a change to
 * the regex, to either split, or to the gate itself moves these rows.
 *
 * WHY `.unit.test.ts`. Every assertion reads `DEVKIT_ROOT` or runs bash against a
 * tmpdir fixture; nothing generates, installs or reads a scaffold, so per
 * `devkit/how-to/update-acceptance-suite.md` this is not a structure-tier acceptance test and
 * belongs where the default `pnpm test` gates it on every PR.
 * `harness/devkit-root.js` is imported DIRECTLY rather than through
 * `harness/index.js`, which would install process-level signal handlers at import
 * time.
 *
 * NON-VACUITY. Two directions, both required:
 *   - the gate must REFUSE a tag belonging to another component (delete the
 *     `if [[ "$TAG_COMPONENT" != "$FRONTEND_COMPONENT" ]]` block and that row
 *     reddens — it is the only thing standing between a wrong tag and three jobs
 *     of downstream resolution);
 *   - the gate must ACCEPT the tag the pre-fix comparison refused, which fails
 *     under ANY respelling that measures the tag against the manifest name —
 *     an inlined `jq` included, since the row grades behaviour, not text.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const PRODUCTION_DEPLOY = '.github/workflows/gco-frontend-deploy-production.yml';
const STAGING_DEPLOY = '.github/workflows/gco-frontend-deploy-staging.yml';
const UPLOAD_ARTIFACTS = '.github/workflows/gco-release-upload-artifacts.yml';
const FRONTEND_PKG_TEMPLATE = 'tools/create-gco-app/templates/components/frontend/package.json.eta';
const PROD_CALLER_TEMPLATE =
  'tools/create-gco-app/templates/.github/workflows/frontend/deploy-production.yml.eta';

/** The component lookup, in the exact spelling both deploy reusables use. */
const COMPONENT_LOOKUP = `jq -r '.packages["'"$FRONTEND_PATH"'"].component' .github/release-please-config.json`;

/** The manifest-name lookup, in the exact spelling both deploy reusables use. */
const PACKAGE_NAME_LOOKUP = `jq -r '.name' "$FRONTEND_PATH/package.json"`;

/**
 * The gate. Deleting this line is the mutation the executable rows below are
 * calibrated against: without it the workflow reads the component, prints it and
 * validates nothing, and a `workers-iam-v3.0.0` tag resolves as a frontend
 * release.
 */
const COMPONENT_GATE = 'if [[ "$TAG_COMPONENT" != "$FRONTEND_COMPONENT" ]]; then';

/**
 * The pre-fix comparison, as it was literally spelled. This is a cheap belt and
 * it is NOT the outcome detector — it matches two spellings of one variable
 * name, and an inlined `jq -r .name` would slip past it. What actually covers a
 * respelling is `accepts the gco-iam release the pre-fix comparison refused`,
 * which runs the step and fails on any comparison against the manifest name
 * however it is written.
 */
const PRE_FIX_COMPARISON_RE = /(!=|==)\s*"?\$\{?FRONTEND_NAME\}?"?/;

function readDevkit(rel: string): string {
  return readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8');
}

/** Pull one step's `run:` body out of a workflow job, by the step's `id:`. */
function stepScript(workflowRel: string, jobId: string, stepId: string): string {
  const doc = parseYaml(readDevkit(workflowRel)) as {
    jobs: Record<string, { steps: { id?: string; run?: string }[] }>;
  };
  // Throw rather than `expect(...).toBeDefined()`: this runs in `beforeAll`, and a soft
  // assertion there would leave every row executing an empty script — green, and proving
  // nothing. A throw fails the file at setup, which is the honest outcome.
  const job = doc.jobs[jobId];
  if (job === undefined) throw new Error(`${workflowRel} has no job \`${jobId}\``);
  const step = job.steps.find((s) => s.id === stepId);
  if (step === undefined) {
    throw new Error(`${workflowRel} job \`${jobId}\` has no step with id \`${stepId}\``);
  }
  if (typeof step.run !== 'string' || step.run.trim() === '') {
    throw new Error(`${workflowRel} step \`${stepId}\` carries no \`run:\` body`);
  }
  return step.run;
}

interface StepResult {
  readonly exitCode: number;
  readonly outputs: Record<string, string>;
  readonly stdout: string;
}

/**
 * Execute a workflow step's `run:` body the way the runner does — `bash -e`,
 * with `$GITHUB_OUTPUT` pointed at a real file so the step's outputs can be read
 * back rather than inferred from its exit code.
 */
function runStepScript(script: string, env: Record<string, string>, cwd: string): StepResult {
  const outFile = path.join(cwd, `__github_output_${Math.random().toString(36).slice(2)}`);
  writeFileSync(outFile, '');
  let exitCode = 0;
  let stdout = '';
  try {
    stdout = execFileSync('bash', ['-e', '-c', script], {
      cwd,
      encoding: 'utf-8',
      env: { ...process.env, ...env, GITHUB_OUTPUT: outFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    // A spawn failure carries no numeric status. Throw it rather than folding it
    // into an exit code — a row asserting `exitCode === 1` must not be satisfied
    // by bash never having run.
    if (typeof e.status !== 'number') throw error;
    exitCode = e.status;
    stdout = e.stdout ?? '';
  }
  const outputs: Record<string, string> = {};
  for (const line of readFileSync(outFile, 'utf-8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) outputs[line.slice(0, eq)] = line.slice(eq + 1);
  }
  rmSync(outFile, { force: true });
  return { exitCode, outputs, stdout };
}

/** A repo-shaped fixture: `<frontendPath>/package.json` + the release-please config. */
function writeRepoFixture(
  root: string,
  frontendPath: string,
  packageName: string,
  component: string,
): void {
  mkdirSync(path.join(root, frontendPath), { recursive: true });
  mkdirSync(path.join(root, '.github'), { recursive: true });
  writeFileSync(
    path.join(root, frontendPath, 'package.json'),
    JSON.stringify({ name: packageName, version: '0.0.0' }),
  );
  writeFileSync(
    path.join(root, '.github/release-please-config.json'),
    JSON.stringify({ packages: { [frontendPath]: { 'release-type': 'node', component } } }),
  );
}

/** The frontend package name `create-gco-app` writes, read from the template itself. */
function scaffoldedPackageName(componentName: string): string {
  const eta = readDevkit(FRONTEND_PKG_TEMPLATE);
  const nameLine = /"name":\s*"([^"]+)"/.exec(eta)?.[1];
  expect(nameLine, `${FRONTEND_PKG_TEMPLATE} declares no "name" field`).toBeDefined();
  return nameLine!.replace(/<%=\s*it\.componentName\s*%>/g, componentName);
}

let workdir = '';
let validateScript = '';
let packageInfoScript = '';

beforeAll(() => {
  workdir = mkdtempSync(path.join(tmpdir(), 'gco-frontend-release-tag-'));
  validateScript = stepScript(PRODUCTION_DEPLOY, 'validate-inputs', 'validate');
  packageInfoScript = stepScript(PRODUCTION_DEPLOY, 'validate-inputs', 'package-info');
});

afterAll(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
});

/**
 * Resolve names, then grade a tag — both steps, both taken from the YAML, run
 * against a repo fixture. This is the whole job under test.
 */
function validate(tag: string, packageName: string, component: string): StepResult {
  const root = mkdtempSync(path.join(workdir, 'repo-'));
  writeRepoFixture(root, 'frontend', packageName, component);
  const resolved = runStepScript(packageInfoScript, { FRONTEND_PATH: 'frontend' }, root);
  expect(resolved.exitCode, `name resolution failed: ${resolved.stdout}`).toBe(0);
  return runStepScript(
    validateScript,
    {
      RELEASE_TAG: tag,
      FRONTEND_PATH: 'frontend',
      FRONTEND_NAME: resolved.outputs['package-name'] ?? '',
      FRONTEND_COMPONENT: resolved.outputs['component'] ?? '',
    },
    root,
  );
}

describe('the validate job — the workflow’s own steps, executed', () => {
  it('resolves the component from release-please-config.json and the name from the manifest', () => {
    const root = mkdtempSync(path.join(workdir, 'repo-'));
    writeRepoFixture(root, 'frontend', 'frontend-template', 'frontend');
    const r = runStepScript(packageInfoScript, { FRONTEND_PATH: 'frontend' }, root);
    expect(r.exitCode).toBe(0);
    expect(r.outputs['component']).toBe('frontend');
    expect(r.outputs['package-name']).toBe('frontend-template');
  });

  it('refuses a repo whose release-please-config.json does not cover the frontend path', () => {
    const root = mkdtempSync(path.join(workdir, 'repo-'));
    writeRepoFixture(root, 'frontend', 'frontend-template', 'frontend');
    writeFileSync(
      path.join(root, '.github/release-please-config.json'),
      JSON.stringify({ packages: { 'some/other/path': { component: 'other' } } }),
    );
    const r = runStepScript(packageInfoScript, { FRONTEND_PATH: 'frontend' }, root);
    expect(r.exitCode).not.toBe(0);
  });

  it('accepts the gco-iam release the pre-fix comparison refused', () => {
    // component `frontend`, package `frontend-template`, tag `frontend-v2.0.0`.
    // ANY comparison of the tag against the manifest name — however spelled,
    // including an inlined `jq -r .name` — reddens this row.
    const r = validate('frontend-v2.0.0', 'frontend-template', 'frontend');
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['is-valid']).toBe('true');
    expect(r.outputs['version']).toBe('2.0.0');
    // The MANIFEST name, not the tag component: this is the archive stem, and
    // `gco-release-upload-artifacts.yml` built the asset from `package.json`.
    expect(r.outputs['package-name']).toBe('frontend-template');
  });

  it('REFUSES a tag belonging to a different component (the gate exists at all)', () => {
    // Delete the component gate from the workflow and this is the row that goes
    // red. Without it `workers-iam-v3.0.0` validates as a frontend release and
    // fails three jobs later, at a stem that was never uploaded.
    const r = validate('workers-iam-v3.0.0', 'frontend-template', 'frontend');
    expect(r.exitCode, r.stdout).not.toBe(0);
    expect(r.outputs['is-valid']).toBe('false');
    expect(r.outputs['package-name']).toBeUndefined();
  });

  it('accepts what the scaffolder emits, which the pre-fix comparison could never accept', () => {
    const component = 'web';
    const packageName = scaffoldedPackageName(component);
    // Guard the guard: if the template ever names the package after the bare
    // component, the two sources coincide and this row proves nothing.
    expect(
      packageName,
      `${FRONTEND_PKG_TEMPLATE} now names the package exactly after the component — this ` +
        'row can no longer distinguish the fixed gate from the pre-fix one',
    ).not.toBe(component);

    const r = validate(`${component}-v1.0.0`, packageName, component);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['package-name']).toBe(packageName);
  });

  it('splits a component that itself contains `-v` (gco-devkit#357)', () => {
    // `${TAG#*-v}` cut at the FIRST `-v` and gave `ault-v1.0.0`.
    const r = validate('frontend-vault-v1.0.0', '@frontend/vault', 'frontend-vault');
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['is-valid']).toBe('true');
    expect(r.outputs['version']).toBe('1.0.0');
  });

  it('refuses malformed tags and accepts a prerelease', () => {
    expect(validate('frontend-2.0.0', 'frontend-template', 'frontend').exitCode).not.toBe(0);
    expect(validate('frontend-v2.0', 'frontend-template', 'frontend').exitCode).not.toBe(0);
    const rc = validate('frontend-v2.0.0-rc.1', 'frontend-template', 'frontend');
    expect(rc.exitCode, rc.stdout).toBe(0);
    expect(rc.outputs['version']).toBe('2.0.0-rc.1');
  });
});

describe('the resolution contract, across the workflows that share it', () => {
  it('the gate compares the tag component against the resolved component', () => {
    expect(
      readDevkit(PRODUCTION_DEPLOY).includes(COMPONENT_GATE),
      `${PRODUCTION_DEPLOY} carries no component gate — a tag from any component would validate`,
    ).toBe(true);
  });

  it('reads the expected tag component from release-please-config.json', () => {
    expect(
      readDevkit(PRODUCTION_DEPLOY).includes(COMPONENT_LOOKUP),
      `${PRODUCTION_DEPLOY} never reads the release-please component, so it cannot know ` +
        'which tags are releases of this frontend',
    ).toBe(true);
  });

  it('never carries the pre-fix comparison against the package.json name', () => {
    const text = readDevkit(PRODUCTION_DEPLOY);
    const offending = text
      .split('\n')
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => PRE_FIX_COMPARISON_RE.test(line))
      .map(([n, line]) => `${PRODUCTION_DEPLOY}:${n}: ${line.trim()}`);
    expect(
      offending,
      'the release tag is graded against the package.json name — unsatisfiable on every ' +
        'scaffolded repo, where the name is @frontend/<component> and the component is <component>',
    ).toEqual([]);
  });

  it('emits the MANIFEST name as `package-name`, which downstream turns into the archive stem', () => {
    const text = readDevkit(PRODUCTION_DEPLOY);
    expect(text.includes(PACKAGE_NAME_LOOKUP)).toBe(true);
    expect(
      text.includes('echo "package-name=$FRONTEND_NAME" >> $GITHUB_OUTPUT'),
      `${PRODUCTION_DEPLOY} publishes a \`package-name\` output that is not the manifest name`,
    ).toBe(true);
  });

  it('resolves both names from the same sources staging and the uploader use', () => {
    const staging = readDevkit(STAGING_DEPLOY);
    expect(staging.includes(COMPONENT_LOOKUP)).toBe(true);
    expect(staging.includes(PACKAGE_NAME_LOOKUP)).toBe(true);
    // The uploader walks every component type, so its path variable is
    // `SERVICE_PATH` — match the lookup, not the caller's spelling of the path.
    expect(
      /jq -r '\.name' "\$[A-Z_]+\/package\.json"/.test(readDevkit(UPLOAD_ARTIFACTS)),
      `${UPLOAD_ARTIFACTS} no longer names the archive from the manifest — the production ` +
        'deploy derives its stem from that assumption and this guard is now stale',
    ).toBe(true);
  });

  it('the scaffolded caller documents the component form the reusable accepts', () => {
    expect(
      // Anchored on `(e.g., `: the bare `<component>-v1.3.0` this pinned before is a
      // substring of the fixed form, and it shipped as gco-devkit#568.
      // `frontend-deploy-defaults.test.ts` compares the RENDERED example with the
      // release-please component.
      readDevkit(PROD_CALLER_TEMPLATE).includes('(e.g., frontend-<%= it.componentName %>-v1.3.0)'),
      `${PROD_CALLER_TEMPLATE} no longer offers a component-form release_tag example — the ` +
        'caller and the reusable have drifted apart again',
    ).toBe(true);
  });
});

describe('negative — the cheap text detector is not vacuous', () => {
  it('flags the PRE-FIX comparison and clears the fixed one', () => {
    // The line run 33157831962 actually executed, verbatim.
    expect(
      PRE_FIX_COMPARISON_RE.test('          if [[ "$PACKAGE_NAME" != "$FRONTEND_NAME" ]]; then'),
    ).toBe(true);
    expect(
      PRE_FIX_COMPARISON_RE.test('if [[ "${RELEASE_TAG%-v*}" != "${FRONTEND_NAME}" ]]; then'),
    ).toBe(true);
    // Stated limit, not a claim of completeness: an inlined lookup is NOT matched
    // here. `accepts the gco-iam release the pre-fix comparison refused` is what
    // catches that, by running the step.
    expect(
      PRE_FIX_COMPARISON_RE.test(
        'if [[ "$TAG_COMPONENT" != "$(jq -r .name "$FRONTEND_PATH/package.json")" ]]; then',
      ),
    ).toBe(false);
    // The fixed comparison and the two lines that legitimately carry the name.
    expect(PRE_FIX_COMPARISON_RE.test(COMPONENT_GATE)).toBe(false);
    expect(
      PRE_FIX_COMPARISON_RE.test('echo "package-name=$FRONTEND_NAME" >> $GITHUB_OUTPUT'),
    ).toBe(false);
    expect(PRE_FIX_COMPARISON_RE.test('echo "Frontend package: $FRONTEND_NAME"')).toBe(false);
  });
});
