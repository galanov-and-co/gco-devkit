/**
 * The records workflows' contract: what each may run, with which credential, and on what.
 *
 * `renovate-records.unit.test.ts` holds every git command the push side runs, since they are all in
 * `renovate-records.mjs`. This file is the second layer, for what a workflow step could add around it: a trigger
 * that admits more than Renovate and release-age cleanup pushes, a secret beside the branch's code, a persisted credential, a branch file
 * written into the privileged job, a git command or an event field written into a `run:`.
 *
 * Leaf imports only: no harness barrel.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { BOT_EMAIL, CLEANUP_BRANCH } from '../../scripts/renovate-records.mjs';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const WRITE_FILE = 'devkit-renovate-records.yml';
const PUSH_FILE = 'devkit-renovate-records-push.yml';
const FLEET = "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}";
const SCRIPT_RUN = 'node tools/create-gco-app/scripts/renovate-records.mjs';

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, unknown>;
  readonly env?: Record<string, string>;
}

interface Job {
  readonly if?: string;
  readonly 'runs-on'?: string;
  readonly permissions?: unknown;
  readonly steps: Step[];
}

interface Workflow {
  readonly name: string;
  readonly on: Record<string, unknown>;
  readonly permissions: Record<string, string>;
  readonly concurrency: { group: string; 'cancel-in-progress': boolean };
  readonly jobs: Record<string, Job>;
}

let writeText = '';
let pushText = '';
let write: Workflow;
let push: Workflow;

beforeAll(async () => {
  writeText = await readFile(path.join(WORKFLOWS, WRITE_FILE), 'utf8');
  pushText = await readFile(path.join(WORKFLOWS, PUSH_FILE), 'utf8');
  write = parseYaml(writeText) as Workflow;
  push = parseYaml(pushText) as Workflow;
});

const onlyJob = (workflow: Workflow): Job => {
  const jobs = Object.values(workflow.jobs);
  expect(jobs).toHaveLength(1);
  return jobs[0]!;
};

const stepById = (job: Job, id: string): Step => {
  const step = job.steps.find((candidate) => candidate.id === id);
  expect(step, `a step with id ${id}`).toBeDefined();
  return step!;
};

const checkouts = (job: Job) => job.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));

/** The checkout every records job must make: full history, nothing persisted, no other ref or path. */
function expectCheckout(job: Job): void {
  const steps = checkouts(job);
  expect(steps).toHaveLength(1);
  expect(steps[0]!.with).toEqual({ 'fetch-depth': 0, 'persist-credentials': false });
}

describe('the write side, devkit-renovate-records.yml', () => {
  it('runs on pushes to renovate/** branches and the release-age cleanup branch only', () => {
    expect(write.name).toBe('Renovate records');
    expect(write.on).toEqual({ push: { branches: ['renovate/**', CLEANUP_BRANCH] } });
  });

  it('names the branch the release-age cleanup opens its pull request from', async () => {
    const cleanup = parseYaml(
      await readFile(path.join(WORKFLOWS, 'devkit-release-age-exceptions.yml'), 'utf8'),
    ) as Workflow;
    const opens = Object.values(cleanup.jobs)
      .flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith('peter-evans/create-pull-request@'));
    expect(opens).toHaveLength(1);
    expect(opens[0]!.with?.['branch']).toBe(CLEANUP_BRANCH);
  });

  it('holds contents: read and no secret', () => {
    expect(write.permissions).toEqual({ contents: 'read' });
    expect(onlyJob(write).permissions).toBeUndefined();
    expect(writeText).not.toMatch(/\bsecrets\s*\./);
  });

  it('takes the fleet route', () => {
    expect(onlyJob(write)['runs-on']).toBe(FLEET);
  });

  it('checks out with full history and persists no credential', () => {
    expectCheckout(onlyJob(write));
  });

  it('runs one at a time per ref, a newer push cancelling the older run', () => {
    expect(write.concurrency).toEqual({ group: 'renovate-records-${{ github.ref }}', 'cancel-in-progress': true });
  });

  it("skips the records bot's own commit", () => {
    expect(onlyJob(write).if).toBe(`\${{ github.event.head_commit.author.email != '${BOT_EMAIL}' }}`);
  });

  it('exits before the install when no mapped source changed', () => {
    const job = onlyJob(write);
    const changed = stepById(job, 'changed');
    expect(changed.run).toBe(`${SCRIPT_RUN} changed`);
    const at = job.steps.indexOf(changed);
    const install = job.steps.findIndex((step) => step.run?.includes('ci-install.mjs'));
    expect(install).toBeGreaterThan(at);
    expect(checkouts(job).every((step) => job.steps.indexOf(step) < at)).toBe(true);
    for (const step of job.steps.slice(at + 1)) {
      expect(step.if, step.name).toBe("${{ steps.changed.outputs.mapped == 'true' }}");
    }
  });
});

const pushJob = () => onlyJob(push);

const runs = () => pushJob().steps.flatMap((step) => (step.run === undefined ? [] : [step.run]));

describe('the push side, devkit-renovate-records-push.yml', () => {
  it('runs on a completed Renovate records run on a renovate/** branch or the release-age cleanup branch only', () => {
    expect(push.on).toEqual({
      workflow_run: { workflows: [write.name], types: ['completed'], branches: ['renovate/**', CLEANUP_BRANCH] },
    });
  });

  it.each([
    ["the run's conclusion", "github.event.workflow_run.conclusion == 'success'"],
    ["the run's event", "github.event.workflow_run.event == 'push'"],
    ['the head repository', 'github.event.workflow_run.head_repository.full_name == github.repository'],
    [
      'the branch',
      `(startsWith(github.event.workflow_run.head_branch, 'renovate/') || github.event.workflow_run.head_branch == '${CLEANUP_BRANCH}')`,
    ],
    ['the workflow path', `github.event.workflow_run.path == '.github/workflows/${WRITE_FILE}'`],
    ["the bot's own commit", `github.event.workflow_run.head_commit.author.email != '${BOT_EMAIL}'`],
  ])('guards %s', (_name, clause) => {
    const condition = (pushJob().if ?? '').replace(/\s+/g, ' ');
    const clauses = condition
      .replace(/^\$\{\{\s*/, '')
      .replace(/\s*\}\}\s*$/, '')
      .split(' && ')
      .map((part) => part.trim());
    expect(clauses).toContain(clause);
  });

  it("gives the built-in token contents: read and actions: read only", () => {
    expect(push.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(pushJob().permissions).toBeUndefined();
  });

  it('is hosted, with the runner-class comment naming the App key', () => {
    expect(pushJob()['runs-on']).toBe('ubuntu-slim');
    const block = pushText.slice(pushText.indexOf('\n  push:\n'), pushText.indexOf('runs-on: ubuntu-slim'));
    expect(block).toMatch(/# runner-class: credential-bearing \(write-capable organisation secret\)/);
    expect(block).toContain('`GH__CI__ORG_BOT_PRIVATE_KEY`');
  });

  it('checks out main with full history, persists no credential and never checks out the branch', () => {
    expectCheckout(pushJob());
  });

  it('pins every action to a full commit SHA with its version beside it, and restores no cache', () => {
    const uses = pushText.split('\n').filter((line) => /^\s*(-\s+)?uses:/.test(line));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    for (const step of pushJob().steps) {
      expect(step.uses ?? '').not.toMatch(/^actions\/(cache|setup-node)@/);
    }
  });

  it('downloads the artifact with a release from 4.1.3 on', () => {
    const line = pushText.split('\n').find((candidate) => candidate.includes('actions/download-artifact@'));
    const version = /# v(\d+)\.(\d+)\.(\d+)$/.exec(line ?? '');
    expect(version).not.toBeNull();
    const [major, minor, patch] = version!.slice(1).map(Number) as [number, number, number];
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(4_001_003);
  });

  it('interpolates nothing into a run: script', () => {
    for (const run of runs()) expect(run).not.toContain('${{');
  });

  it("runs no package manager, and node only on main's renovate-records.mjs", () => {
    for (const run of runs()) {
      expect(run).not.toMatch(/\b(pnpm|npm|npx|tsx|yarn|corepack)\b/);
      const commands = run.split(/\n|&&|;|\|/).map((part) => part.trim()).filter((part) => part !== '');
      for (const command of commands) expect(command.startsWith(`${SCRIPT_RUN} `), command).toBe(true);
    }
  });

  it('writes git commands only in renovate-records.mjs: no run: names git or the extraheader', () => {
    for (const run of runs()) {
      expect(run).not.toMatch(/\bgit\b/);
      expect(run).not.toMatch(/extraheader/i);
    }
  });

  it("hands the mint step's output to the push step's env alone", () => {
    const job = pushJob();
    const mint = stepById(job, 'app-token');
    const readers = job.steps.filter((step) => JSON.stringify(step).includes('steps.app-token.outputs'));
    expect(readers.map((step) => step.name)).toEqual(['Push the records commit']);
    const pushStep = readers[0]!;
    expect(pushStep.env?.['RECORDS_PUSH_TOKEN']).toBe('${{ steps.app-token.outputs.token }}');
    expect(pushText.match(/steps\.app-token\.outputs/g)).toHaveLength(1);
    expect(job.steps.indexOf(mint)).toBeLessThan(job.steps.indexOf(pushStep));
  });

  it("mints and pushes only when the check wrote a tree, and push reads it through env", () => {
    const job = pushJob();
    const check = stepById(job, 'check');
    expect(check.run?.replace(/\s+/g, ' ')).toBe(`${SCRIPT_RUN} check --diff "$RUNNER_TEMP/renovate-records/records.diff"`);
    const mint = stepById(job, 'app-token');
    const pushStep = job.steps.find((step) => step.run === `${SCRIPT_RUN} push`);
    expect(pushStep).toBeDefined();
    for (const step of [mint, pushStep!]) expect(step.if).toBe("${{ steps.check.outputs.tree != '' }}");
    expect(pushStep!.env?.['TREE']).toBe('${{ steps.check.outputs.tree }}');
    expect(job.steps.indexOf(check)).toBeLessThan(job.steps.indexOf(mint));
  });

  it('runs one at a time per head branch, never cancelling a run that may be pushing', () => {
    expect(push.concurrency).toEqual({
      group: 'renovate-records-push-${{ github.event.workflow_run.head_branch }}',
      'cancel-in-progress': false,
    });
  });

  it('mints a token for gco-devkit and contents: write alone', () => {
    const mint = stepById(pushJob(), 'app-token');
    expect(mint.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/);
    expect(mint.with).toEqual({
      'app-id': '${{ vars.GCO_APP_ID }}',
      'private-key': '${{ secrets.GH__CI__ORG_BOT_PRIVATE_KEY }}',
      owner: '${{ github.repository_owner }}',
      repositories: 'gco-devkit',
      'permission-contents': 'write',
    });
  });
});

describe("the records bot's email", () => {
  it("is renovate.json's gitIgnoredAuthors entry and not Renovate's own author", async () => {
    const renovate = JSON.parse(await readFile(path.join(DEVKIT_ROOT, 'renovate.json'), 'utf8')) as {
      gitIgnoredAuthors?: string[];
    };
    expect(renovate.gitIgnoredAuthors).toEqual([BOT_EMAIL]);
    const renovateWorkflow = parseYaml(await readFile(path.join(WORKFLOWS, 'devkit-renovate.yml'), 'utf8')) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    const steps = Object.values(renovateWorkflow.jobs).flatMap((job) => job.steps);
    const authors = steps.flatMap((step) =>
      step.env?.['RENOVATE_GIT_AUTHOR'] ? [step.env['RENOVATE_GIT_AUTHOR']] : [],
    );
    // One author across every Renovate action step: the Renovate step and its retry.
    const actionSteps = steps.filter((step) => step.uses?.startsWith('renovatebot/github-action@'));
    expect(actionSteps.length).toBeGreaterThan(0);
    expect(authors).toHaveLength(actionSteps.length);
    expect(new Set(authors).size).toBe(1);
    const renovateEmail = /<([^>]+)>/.exec(authors[0]!)?.[1];
    expect(renovateEmail).toBeDefined();
    expect(renovateEmail).not.toBe(BOT_EMAIL);
    // A platform commit ignores the author above and writes the App's, which is BOT_EMAIL.
    for (const step of actionSteps) expect(step.env?.['RENOVATE_PLATFORM_COMMIT']).toBe('disabled');
    for (const text of [writeText, pushText]) expect(text).toContain(BOT_EMAIL);
  });
});
