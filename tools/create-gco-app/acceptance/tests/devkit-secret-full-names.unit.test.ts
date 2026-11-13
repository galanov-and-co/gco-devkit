/**
 * UNIT — the first of 13.1's two gco-devkit releases (hub host plan; `portfolio/rules/secrets.md` §7): every
 * `gco-*` reusable accepts each renamed CI secret under its old name and its full name, so consumers move one
 * repository at a time, and `gco-workers-deploy.yml` reads its Cloudflare token and account id by a name its caller
 * may set. That such a read reaches an environment secret the reusable does not declare, when the caller passes
 * `secrets: inherit`, was measured once: a one-off proof run in gco-devkit on 2026-11-13 (the PR that added this
 * file cites the run) read both an undeclared and a declared stub of the environment its job bound. The proof
 * workflows were then removed; this file holds the read shape that relies on it.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  FULL_NAMES,
  SECRET_NAME_INPUTS,
  declarationProblems,
  readProblems,
} from '../harness/secret-full-names.js';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const read = (name: string) => readFileSync(path.join(WORKFLOWS, name), 'utf-8');
const reusables = readdirSync(WORKFLOWS).filter((f) => /^gco-.*\.yml$/.test(f));

interface Job {
  environment?: unknown;
  uses?: string;
  with?: Record<string, unknown>;
  secrets?: unknown;
  steps?: { env?: Record<string, string>; with?: Record<string, string> }[];
}
interface Workflow {
  on: {
    workflow_call?: {
      inputs?: Record<string, { required?: boolean; type?: string; default?: string }>;
      secrets?: Record<string, { required?: boolean }>;
    };
  };
  jobs: Record<string, Job>;
}
const load = (name: string) => parseYaml(read(name)) as Workflow;

describe('every gco-* reusable accepts a renamed secret under both names', () => {
  it('reads the reusables', () => {
    // A scan that found nothing would pass every assertion below.
    expect(reusables.length).toBeGreaterThanOrEqual(30);
    const declaring = reusables.filter((f) =>
      Object.keys(load(f).on.workflow_call?.secrets ?? {}).some((name) => name in FULL_NAMES),
    );
    expect(declaring.length).toBeGreaterThan(15);
  });

  it.each(reusables)('%s declares each renamed secret under its full name too, both optional', (file) => {
    expect(declarationProblems(read(file))).toEqual([]);
  });

  it.each(reusables)('%s reads each renamed secret by its full name first', (file) => {
    expect(readProblems(read(file))).toEqual([]);
  });

  it('declares no full name without its old name, so a mapping caller can still pass the old one', () => {
    for (const file of reusables) {
      const declared = Object.keys(load(file).on.workflow_call?.secrets ?? {});
      for (const [old, full] of Object.entries(FULL_NAMES))
        if (declared.includes(full)) expect(declared, `${file}: ${full} without ${old}`).toContain(old);
    }
  });

  it("keeps AUTH_SECRET's name: one caller supplies it", () => {
    const secrets = load('gco-e2e-ci.yml').on.workflow_call?.secrets ?? {};
    expect(Object.keys(secrets).sort()).toEqual([
      'AUTH_SECRET',
      'GH__CI__PACKAGES_R_TOKEN',
      'PACKAGES_READ_TOKEN',
    ]);
  });
});

describe('the checks reject the shapes they claim to', () => {
  const reusable = (secrets: string, body: string) =>
    `on:\n  workflow_call:\n    secrets:\n${secrets}\njobs:\n  a:\n    steps:\n      - run: x\n        env:\n          T: ${body}\n`;
  const both = '      EXPO_TOKEN:\n        required: false\n      EXPO__CI__RW_TOKEN:\n        required: false';

  it('passes the release-1 shape', () => {
    const text = reusable(both, '${{ secrets.EXPO__CI__RW_TOKEN || secrets.EXPO_TOKEN }}');
    expect(declarationProblems(text)).toEqual([]);
    expect(readProblems(text)).toEqual([]);
  });

  it('flags an old name declared alone, and a required one', () => {
    expect(declarationProblems(reusable('      EXPO_TOKEN:\n        required: true', '${{ secrets.EXPO_TOKEN }}')))
      .toEqual([
        'declares EXPO_TOKEN but not its full name EXPO__CI__RW_TOKEN',
        'EXPO_TOKEN must be required: false',
      ]);
  });

  it('flags an old name read alone or before the full name, and ignores comments', () => {
    expect(readProblems(reusable(both, '${{ secrets.EXPO_TOKEN }}'))).toHaveLength(1);
    expect(readProblems(reusable(both, '${{ secrets.EXPO_TOKEN || secrets.EXPO__CI__RW_TOKEN }}'))).toHaveLength(1);
    expect(readProblems('# token: ${{ secrets.EXPO_TOKEN }}\n')).toEqual([]);
  });

  it('accepts the input-indexed read only for a secret that has a name input', () => {
    expect(readProblems('x: ${{ secrets[inputs.cloudflare-api-token-secret] || secrets.CLOUDFLARE_API_TOKEN }}'))
      .toEqual([]);
    expect(readProblems('x: ${{ secrets[inputs.expo-token-secret] || secrets.EXPO_TOKEN }}')).toHaveLength(1);
  });
});

describe('gco-workers-deploy.yml reads its Cloudflare secrets by a name its caller may set', () => {
  const workflow = load('gco-workers-deploy.yml');

  it.each(Object.entries(SECRET_NAME_INPUTS))('%s: input %s, optional, defaulting to the full name', (old, input) => {
    expect(workflow.on.workflow_call?.inputs?.[input]).toMatchObject({
      required: false,
      type: 'string',
      default: FULL_NAMES[old],
    });
  });

  it('CLOUDFLARE_API_TOKEN is no longer required', () => {
    expect(workflow.on.workflow_call?.secrets?.['CLOUDFLARE_API_TOKEN']).toEqual({ required: false });
  });

  it('reads through the inputs only in the jobs that bind an environment, and in each of them', () => {
    const indexing = Object.entries(workflow.jobs)
      .filter(([, job]) => JSON.stringify(job.steps ?? []).includes('secrets[inputs.'))
      .map(([id, job]) => {
        expect(job.environment, `${id} indexes secrets without binding an environment`).toBe(
          '${{ inputs.environment }}',
        );
        return id;
      });
    expect(indexing.sort()).toEqual(['deploy', 'migrate-d1']);
  });
});

describe('gco-mobile-deploy.yml refuses a missing token before anything ships', () => {
  // EXPO_TOKEN and SENTRY_AUTH_TOKEN were required until they took their full names; now a caller that passes
  // neither name gets past the call. Each job that ships before its Sentry step must refuse an empty pair first.
  const workflow = load('gco-mobile-deploy.yml');
  const GUARD_ENV = {
    EXPO_TOKEN: '${{ secrets.EXPO__CI__RW_TOKEN || secrets.EXPO_TOKEN }}',
    SENTRY_AUTH_TOKEN: '${{ secrets.SENTRY__CI__RW_TOKEN || secrets.SENTRY_AUTH_TOKEN }}',
  };
  interface Step {
    name?: string;
    env?: Record<string, string>;
    run?: string;
  }
  const guardOf = (steps: Step[]) => steps.findIndex((s) => s.name === 'Refuse a missing Expo or Sentry token');
  const runGuard = (script: string, env: Record<string, string>) =>
    spawnSync('bash', ['-e', '-c', script], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf-8' });

  it.each([
    ['store-release', /eas build/],
    ['ota-update', /eas update/],
  ])('%s checks both tokens before the step that ships', (jobId, ships) => {
    const steps = (workflow.jobs[jobId]?.steps ?? []) as Step[];
    const guard = guardOf(steps);
    const shipping = steps.findIndex((s) => ships.test(s.run ?? ''));
    expect(guard, `${jobId} has no guard`).toBeGreaterThanOrEqual(0);
    expect(shipping).toBeGreaterThan(guard);
    // Only the routing-evidence step, which changes nothing, may run before it.
    expect(steps.slice(0, guard).map((s) => s.name)).toEqual(['Record runner identity']);
    const step = steps[guard]!;
    expect(step.env).toEqual(GUARD_ENV);
    const script = step.run ?? '';
    expect(runGuard(script, { EXPO_TOKEN: 'x', SENTRY_AUTH_TOKEN: 'y' }).status).toBe(0);
    const partial: Record<string, string>[] = [{ EXPO_TOKEN: 'x' }, { SENTRY_AUTH_TOKEN: 'y' }, {}];
    for (const env of partial) {
      const result = runGuard(script, env);
      expect(result.status, JSON.stringify(Object.keys(env))).toBe(1);
      expect(result.stdout).toContain('::error::Missing secret:');
    }
  });
});
