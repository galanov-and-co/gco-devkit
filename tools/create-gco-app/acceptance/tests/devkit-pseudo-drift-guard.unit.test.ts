/**
 * The pseudo-locale drift check's FIRST no-op layer — the one in the reusable
 * workflow — demonstrated rather than reasoned about.
 *
 * Two things make it worth executing rather than reading:
 *
 *  1. **Reach.** `gco-frontend-ci.yml` reaches every existing repository the
 *     moment the moving `v1` tag moves. A project scaffolded before the
 *     generator existed has no `i18n:pseudo:check` script, and `pnpm run` on a
 *     missing script exits 1 — so without this guard the tag move reddens repos
 *     that never opted into anything.
 *  2. **Nothing else covers it.** The acceptance suite's §2 mapping check
 *     buckets this step `infra` (its body opens with a shell guard), so the
 *     check that every project-script step names a real scaffolded script does
 *     not reach the `pnpm run i18n:pseudo:check` inside it. That mapping is
 *     asserted here instead, directly against the frontend template's
 *     `package.json.eta`.
 *  3. **Location.** The guard reads `./package.json` and the check reads
 *     `./messages`, so the step is the drift check only where its working
 *     directory is the frontend component. Move it to a job with no
 *     `defaults.run.working-directory` and it inspects the REPOSITORY ROOT,
 *     finds no script, prints SKIPPED and exits 0 for every consumer, forever —
 *     with the step's own body unchanged, so nothing that reads only the body
 *     can see it. The owning job's resolved working directory is asserted.
 *
 * The guard is extracted from the workflow rather than restated, so a test that
 * passes cannot be describing a step the workflow no longer has.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-frontend-ci.yml');
const STEP_NAME = 'Pseudo-locale catalog drift check';
const SCRIPT = 'i18n:pseudo:check';

/** Where the guard runs. `${{ inputs.frontend-path }}`, or the guard is inert. */
const REQUIRED_WORKING_DIRECTORY = '${{ inputs.frontend-path }}';

interface WorkflowJob {
  defaults?: { run?: { 'working-directory'?: string } };
  steps?: { name?: string; run?: string; 'working-directory'?: string }[];
}

interface WorkflowShape {
  jobs: Record<string, WorkflowJob>;
}

/** Every job carrying the step, with the working directory that step resolves to. */
async function findGuard(): Promise<
  { job: string; run: string; workingDirectory: string | undefined }[]
> {
  const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as WorkflowShape;
  return Object.entries(doc.jobs).flatMap(([job, body]) =>
    (body.steps ?? [])
      .filter((step) => step.name === STEP_NAME && step.run !== undefined)
      .map((step) => ({
        job,
        run: step.run!,
        // A step-level `working-directory` wins over the job default; neither
        // present means the repository root.
        workingDirectory: step['working-directory'] ?? body.defaults?.run?.['working-directory'],
      })),
  );
}

async function readGuard(): Promise<string> {
  const found = await findGuard();
  if (found.length === 0) {
    throw new Error(
      `${WORKFLOW} has no \`${STEP_NAME}\` step with a \`run:\` body — the drift check is unwired`,
    );
  }
  return found[0]!.run;
}

const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A project directory carrying just the `package.json` the guard inspects. */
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
 * Run the guard with `pnpm` stubbed by a recorder, so the assertion is on what
 * the guard DECIDED — skip, or hand over to the script — without needing an
 * installed project.
 */
async function runGuard(cwd: string): Promise<{ status: number; out: string; ranPnpm: boolean }> {
  await writeFile(path.join(cwd, 'pnpm'), '#!/bin/sh\necho "PNPM-INVOKED $*"\nexit 0\n', {
    mode: 0o755,
  });
  const result = spawnSync('sh', ['-e', '-c', await readGuard()], {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${cwd}:${process.env['PATH'] ?? ''}` },
  });
  const out = `${result.stdout}${result.stderr}`;
  return { status: result.status ?? -1, out, ranPnpm: out.includes('PNPM-INVOKED') };
}

describe('the reusable workflow’s pseudo-locale drift step', () => {
  it('runs in the FRONTEND directory, in exactly one job', async () => {
    // The guard reads `./package.json` and the check reads `./messages`, so the
    // step is only the drift check at all if its working directory is the
    // frontend component. Move it to a job with no `defaults.run.
    // working-directory` and it inspects the REPOSITORY ROOT package.json,
    // finds no `i18n:pseudo:check`, prints SKIPPED and exits 0 — for every
    // consumer, forever, with the job green. Nothing else would report that:
    // the guard's own body is unchanged, so a body-only assertion passes.
    const found = await findGuard();

    expect(found.map((entry) => entry.job)).toHaveLength(1);
    expect(found[0]!.workingDirectory, `${STEP_NAME} runs in ${found[0]!.job}`).toBe(
      REQUIRED_WORKING_DIRECTORY,
    );
  });

  it('runs the script the frontend template actually declares', async () => {
    expect(await readGuard()).toContain(`pnpm run ${SCRIPT}`);

    // Read as TEXT, not parsed: `package.json.eta` is an Eta template, and a
    // future control block in it would turn a JSON.parse here into a failure
    // about the wrong thing.
    const template = await readFile(
      path.join(PACKAGE_ROOT, 'templates/components/frontend/package.json.eta'),
      'utf-8',
    );
    expect(template).toContain(`"${SCRIPT}":`);
  });

  it('NO-OPS with a named reason on a project scaffolded before this plan', async () => {
    // No `i18n:pseudo:check` — the shape every existing repository has when the
    // `v1` tag moves. `pnpm run <missing>` exits 1, so a guard that let this
    // through would redden every one of them.
    const result = await runGuard(await makeProject({ build: 'astro build' }));

    expect(result.status).toBe(0);
    expect(result.ranPnpm).toBe(false);
    expect(result.out).toContain('SKIPPED');
    expect(result.out).toContain('scaffolded before the pseudo-locale generator');
  });

  it('HANDS OVER to the script on a project that declares it', async () => {
    const result = await runGuard(
      await makeProject({ [SCRIPT]: 'tsx scripts/i18n/pseudo-catalog-cli.ts --check' }),
    );

    expect(result.status).toBe(0);
    expect(result.ranPnpm).toBe(true);
    expect(result.out).toContain(`run ${SCRIPT}`);
    // Positive control on the negative above: the skip message must be absent
    // here, or "SKIPPED" would be an assertion about nothing.
    expect(result.out).not.toContain('SKIPPED');
  });
});
