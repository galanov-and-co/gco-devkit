/**
 * THE ARTIFACT SUFFIX IS DERIVED TWICE, and the halves must agree.
 *
 * The `build-website` composite names what it uploads from its own `artifact-suffix`
 * step; `gco-website-ci.yml`'s `setup` job derives the suffix every other job
 * downloads by. Each site carries only a prose comment saying the other must match.
 * Drift never fails devkit's own CI: it fails a CONSUMER's, as a missing artifact
 * (gco-devkit#209). So the two steps are compared here, and so are the names on
 * both sides of the upload.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const COMPOSITE = path.join(DEVKIT_ROOT, '.github/actions/build-website/action.yml');
const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-website-ci.yml');

const UPLOADED_SUFFIX = '${{ steps.artifact-suffix.outputs.value }}';
const DOWNLOADED_SUFFIX = '${{ needs.setup.outputs.artifact-suffix }}';
/** The suffix the build job derives itself, after the composite, for the served pages it uploads. */
const BUILD_JOB_SUFFIX = '${{ steps.suffix.outputs.value }}';

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: { name?: string; 'website-path'?: string };
}

interface Job {
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}

async function compositeSteps(): Promise<Step[]> {
  const doc = parseYaml(await readFile(COMPOSITE, 'utf-8')) as { runs: { steps: Step[] } };
  return doc.runs.steps;
}

async function workflowJobs(): Promise<Record<string, Job>> {
  const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as { jobs: Record<string, Job> };
  return doc.jobs;
}

/** The step with `id`, which must exist exactly once. */
function stepWithId(steps: readonly Step[], id: string): Step {
  const found = steps.filter((step) => step.id === id);
  expect(found, `exactly one step with id \`${id}\``).toHaveLength(1);
  return found[0]!;
}

describe('the artifact suffix the composite uploads by and the workflow downloads by', () => {
  it('is derived by byte-identical steps', async () => {
    const composite = stepWithId(await compositeSteps(), 'artifact-suffix');
    const setup = (await workflowJobs())['setup'];
    const workflow = stepWithId(setup?.steps ?? [], 'suffix');
    // The build job derives it again for the served pages: from the composite's output, a run of the workflow at a
    // ref other than `v1` would read an output the `@v1` composite may lack.
    const build = stepWithId((await workflowJobs())['build_website']?.steps ?? [], 'suffix');

    expect(composite.run).toBeDefined();
    expect(workflow.run).toBe(composite.run);
    expect(workflow.env).toEqual(composite.env);
    expect(build.run).toBe(composite.run);
    expect(build.env).toEqual(composite.env);
    // The setup job exports that step's value, under the name every download reads.
    expect(setup?.outputs?.['artifact-suffix']).toBe('${{ steps.suffix.outputs.value }}');
  });

  it('feeds both derivations the same website path', async () => {
    // The identical `env` reads `inputs.website-path` in two contexts: the workflow's inputs in
    // `setup`, the composite's own (defaulting to `website`) inside it. They agree only if the
    // workflow hands its input to the composite unchanged.
    const jobs = await workflowJobs();
    const calls = Object.values(jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => (step.uses ?? '').includes('/.github/actions/build-website@'));
    expect(calls).toHaveLength(1);
    const derivation = stepWithId(jobs['setup']?.steps ?? [], 'suffix');
    expect(derivation.env?.['WEBSITE_PATH']).toBe('${{ inputs.website-path }}');
    expect(calls[0]?.with?.['website-path']).toBe(derivation.env?.['WEBSITE_PATH']);
  });

  it('turns the website path into a slash-free name', async () => {
    const { run, env } = stepWithId(await compositeSteps(), 'artifact-suffix');
    const dir = await mkdtemp(path.join(tmpdir(), 'gco-artifact-suffix-'));
    try {
      const output = path.join(dir, 'output');
      const result = spawnSync('bash', ['-e', '-c', run ?? ''], {
        encoding: 'utf-8',
        env: {
          PATH: process.env['PATH'] ?? '',
          GITHUB_OUTPUT: output,
          WEBSITE_PATH: 'apps/web/main',
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(Object.keys(env ?? {})).toEqual(['WEBSITE_PATH']);
      expect(await readFile(output, 'utf-8')).toBe('value=apps-web-main\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('names every artifact the composite uploads the way the workflow downloads it', async () => {
    const uploaded = (await compositeSteps())
      .filter((step) => (step.uses ?? '').startsWith('actions/upload-artifact'))
      .map((step) => step.with?.name ?? '');
    // Denominator: the dist and the Astro types. Fewer would leave a download unchecked.
    expect(uploaded).toHaveLength(2);

    const downloaded = Object.values(await workflowJobs())
      .flatMap((job) => job.steps ?? [])
      .filter((step) => (step.uses ?? '').startsWith('actions/download-artifact'))
      .map((step) => step.with?.name ?? '');

    for (const name of uploaded) {
      expect(name, 'an upload not named by the composite’s own suffix').toMatch(
        new RegExp(`^[a-z-]+-${UPLOADED_SUFFIX.replace(/[$.{}]/g, '\\$&')}$`),
      );
      const prefix = name.slice(0, -UPLOADED_SUFFIX.length);
      const reads = downloaded.filter((candidate) => candidate.startsWith(prefix));
      expect(reads.length, `no job downloads \`${prefix}*\``).toBeGreaterThan(0);
      expect(new Set(reads)).toEqual(new Set([`${prefix}${DOWNLOADED_SUFFIX}`]));
    }

    // The build job uploads the served pages and a cf website's Build Output after the composite, by the suffix it
    // derives itself.
    const buildJobUploads = Object.values(await workflowJobs())
      .flatMap((job) => job.steps ?? [])
      .filter((step) => (step.uses ?? '').startsWith('actions/upload-artifact'))
      .map((step) => step.with?.name ?? '')
      .filter((name) => name.endsWith(BUILD_JOB_SUFFIX));
    expect(buildJobUploads).toEqual([
      `website-served-pages-${BUILD_JOB_SUFFIX}`,
      `website-build-output-${BUILD_JOB_SUFFIX}`,
    ]);
    for (const name of buildJobUploads) {
      const prefix = name.slice(0, -BUILD_JOB_SUFFIX.length);
      expect(downloaded, `no job downloads \`${prefix}*\``).toContain(`${prefix}${DOWNLOADED_SUFFIX}`);
    }

    // And the other way: a download whose prefix matches no upload is a missing artifact too.
    const prefixes = [
      ...uploaded.map((name) => name.slice(0, -UPLOADED_SUFFIX.length)),
      ...buildJobUploads.map((name) => name.slice(0, -BUILD_JOB_SUFFIX.length)),
    ];
    for (const name of downloaded) {
      expect(name.endsWith(DOWNLOADED_SUFFIX), name).toBe(true);
      expect(prefixes, `\`${name}\` downloads nothing the composite uploads`).toContain(
        name.slice(0, -DOWNLOADED_SUFFIX.length),
      );
    }
  });

  it('runs every job that reads the suffix after setup', async () => {
    // Without `needs: setup`, `needs.setup.outputs.artifact-suffix` evaluates empty, and the job
    // reads or writes an artifact whose name has no suffix at all.
    const readers = Object.entries(await workflowJobs()).filter(([, job]) =>
      JSON.stringify(job).includes('needs.setup.outputs.'),
    );
    expect(readers.length).toBeGreaterThan(0);
    for (const [name, job] of readers) {
      expect([job.needs ?? []].flat(), `job \`${name}\``).toContain('setup');
    }
  });
});
