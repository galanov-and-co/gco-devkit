/**
 * UNIT — the second of 13.1's two gco-devkit releases (hub host plan; `portfolio/rules/secrets.md` §7): every
 * `gco-*` reusable declares and reads each renamed CI secret under its full name alone, with no old-name fallback save
 * the ones `KEPT` names (each in its listed reusables, until its hub plan step), and `gco-workers-deploy.yml` reads its Cloudflare token and account id by a name its caller may set. That such a read reaches an environment secret the reusable does not declare, when the caller passes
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
  KEPT,
  SECRET_NAME_INPUTS,
  declarationProblems,
  expressions,
  keptIn,
  oldNamesUsed,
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

describe('every gco-* reusable reads a renamed secret by its full name alone', () => {
  it('reads the reusables', () => {
    // A scan that found nothing would pass every assertion below.
    expect(reusables.length).toBeGreaterThanOrEqual(30);
    const declaring = reusables.filter((f) =>
      Object.keys(load(f).on.workflow_call?.secrets ?? {}).some((name) =>
        Object.values(FULL_NAMES).includes(name),
      ),
    );
    expect(declaring.length).toBeGreaterThan(15);
  });

  it.each(reusables)('%s declares no old name it may not keep, and each name optional', (file) => {
    expect(declarationProblems(read(file), keptIn(file))).toEqual([]);
  });

  it.each(reusables)('%s reads no old name, save a kept one in its fallback shape', (file) => {
    expect(readProblems(read(file), keptIn(file))).toEqual([]);
  });

  it("keeps AUTH_SECRET's name: one caller supplies it", () => {
    const secrets = load('gco-e2e-ci.yml').on.workflow_call?.secrets ?? {};
    expect(Object.keys(secrets).sort()).toEqual(['AUTH_SECRET', 'GH__CI__PACKAGES_R_TOKEN']);
  });
});

describe(`the old names kept until ${KEPT.step} are exactly those KEPT lists`, () => {
  it('keeps CLOUDFLARE_API_TOKEN alone, until 13.6(b)', () => {
    expect(KEPT.step).toBe('13.6(b)');
    expect(Object.keys(KEPT.files)).toEqual(['CLOUDFLARE_API_TOKEN']);
  });

  it('every listed reusable exists, declares the kept name optional and reads it as a fallback', () => {
    for (const [old, files] of Object.entries(KEPT.files)) {
      for (const file of files) {
        expect(reusables, file).toContain(file);
        expect(load(file).on.workflow_call?.secrets?.[old], `${file} declares ${old}`).toEqual({
          required: false,
        });
        expect(
          expressions(read(file)).filter((e) => e.endsWith(` || secrets.${old}`)).length,
          `${file} reads ${old} as a fallback`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('no other reusable declares or reads a kept name, and none reads another old name', () => {
    const using = Object.fromEntries(
      reusables
        .map((f) => [f, oldNamesUsed(read(f))] as const)
        .filter(([, names]) => names.length > 0),
    );
    const expected = Object.fromEntries(
      reusables.map((f) => [f, keptIn(f)] as const).filter(([, names]) => names.length > 0),
    );
    expect(using).toEqual(expected);
  });

  it('gco-workers-deploy.yml keeps the token fallback, never the account-id one', () => {
    const exprs = expressions(read('gco-workers-deploy.yml'));
    expect(exprs.filter((e) => e.includes('secrets[inputs.cloudflare-api-token-secret]'))).toEqual(
      Array(3).fill('secrets[inputs.cloudflare-api-token-secret] || secrets.CLOUDFLARE_API_TOKEN'),
    );
    expect(exprs.filter((e) => e.includes('secrets[inputs.cloudflare-account-id-secret]'))).toEqual(
      Array(2).fill('secrets[inputs.cloudflare-account-id-secret]'),
    );
  });
});

describe('the checks reject the shapes they claim to', () => {
  const reusable = (secrets: string, body: string) =>
    `on:\n  workflow_call:\n    secrets:\n${secrets}\njobs:\n  a:\n    steps:\n      - run: x\n        env:\n          T: ${body}\n`;
  const full = '      EXPO__CI__RW_TOKEN:\n        required: false';
  const both = '      EXPO_TOKEN:\n        required: false\n' + full;

  it('passes the release-2 shape', () => {
    const text = reusable(full, '${{ secrets.EXPO__CI__RW_TOKEN }}');
    expect(declarationProblems(text)).toEqual([]);
    expect(readProblems(text)).toEqual([]);
  });

  it('flags the release-1 shape: the old name declared and read as a fallback', () => {
    const text = reusable(both, '${{ secrets.EXPO__CI__RW_TOKEN || secrets.EXPO_TOKEN }}');
    expect(declarationProblems(text)).toEqual([
      'declares the old name EXPO_TOKEN; declare EXPO__CI__RW_TOKEN alone',
    ]);
    expect(readProblems(text)).toEqual([
      'reads the old name EXPO_TOKEN in `secrets.EXPO__CI__RW_TOKEN || secrets.EXPO_TOKEN`',
    ]);
  });

  it('flags a required full name', () => {
    expect(
      declarationProblems(
        reusable(
          '      EXPO__CI__RW_TOKEN:\n        required: true',
          '${{ secrets.EXPO__CI__RW_TOKEN }}',
        ),
      ),
    ).toEqual(['EXPO__CI__RW_TOKEN must be required: false']);
  });

  it('flags an old name read alone, and ignores comments', () => {
    expect(readProblems(reusable(full, '${{ secrets.EXPO_TOKEN }}'))).toHaveLength(1);
    expect(readProblems('# token: ${{ secrets.EXPO_TOKEN }}\n')).toEqual([]);
  });

  it('flags the bracket forms of an old name', () => {
    expect(readProblems("x: ${{ secrets['EXPO_TOKEN'] }}")).toEqual([
      "reads the old name EXPO_TOKEN in `secrets['EXPO_TOKEN']`",
    ]);
    expect(readProblems('x: ${{ secrets["EXPO_TOKEN"] }}')).toHaveLength(1);
    expect(
      readProblems("x: ${{ secrets[ 'EXPO_TOKEN' ] || secrets.EXPO__CI__RW_TOKEN }}"),
    ).toHaveLength(1);
    expect(readProblems("x: ${{ secrets['EXPO__CI__RW_TOKEN'] }}")).toEqual([]);
  });

  it('reads an expression that spans lines whole', () => {
    const text = 'x: >-\n  ${{ secrets.EXPO__CI__RW_TOKEN\n    || secrets.EXPO_TOKEN }}\n';
    expect(expressions(text)).toEqual(['secrets.EXPO__CI__RW_TOKEN || secrets.EXPO_TOKEN']);
    expect(readProblems(text)).toEqual([
      'reads the old name EXPO_TOKEN in `secrets.EXPO__CI__RW_TOKEN || secrets.EXPO_TOKEN`',
    ]);
  });

  it('allows a kept name only where it is kept, only in its fallback shape', () => {
    const fallback =
      'x: ${{ secrets.CLOUDFLARE__CI__WORKERS_RW_TOKEN || secrets.CLOUDFLARE_API_TOKEN }}';
    const indexed =
      'x: ${{ secrets[inputs.cloudflare-api-token-secret] || secrets.CLOUDFLARE_API_TOKEN }}';
    const kept = ['CLOUDFLARE_API_TOKEN'];
    expect(readProblems(fallback, kept)).toEqual([]);
    expect(readProblems(indexed, kept)).toEqual([]);
    expect(readProblems(fallback)).toHaveLength(1);
    expect(readProblems(indexed)).toHaveLength(2);
    // Where the old name is kept, its full name or name input read without the fallback is refused.
    expect(readProblems('x: ${{ secrets.CLOUDFLARE__CI__WORKERS_RW_TOKEN }}', kept)).toHaveLength(
      1,
    );
    expect(
      readProblems("x: ${{ secrets['CLOUDFLARE__CI__WORKERS_RW_TOKEN'] }}", kept),
    ).toHaveLength(1);
    expect(
      readProblems('x: ${{ secrets[inputs.cloudflare-api-token-secret] }}', kept),
    ).toHaveLength(1);
    expect(readProblems('x: ${{ secrets.CLOUDFLARE__CI__WORKERS_RW_TOKEN }}')).toEqual([]);
    // Alone, in brackets, or the account id's fallback: refused even where the token's is kept.
    expect(readProblems('x: ${{ secrets.CLOUDFLARE_API_TOKEN }}', kept)).toHaveLength(1);
    expect(readProblems("x: ${{ secrets['CLOUDFLARE_API_TOKEN'] }}", kept)).toHaveLength(1);
    expect(
      readProblems(
        'x: ${{ secrets[inputs.cloudflare-account-id-secret] || secrets.CLOUDFLARE_ACCOUNT_ID }}',
        kept,
      ),
    ).toHaveLength(2);
    const declared = '      CLOUDFLARE_API_TOKEN:\n        required: false';
    expect(declarationProblems(reusable(declared, '${{ x }}'), kept)).toEqual([]);
    expect(declarationProblems(reusable(declared, '${{ x }}'))).toHaveLength(1);
    expect(
      declarationProblems(
        reusable('      CLOUDFLARE_API_TOKEN:\n        required: true', '${{ x }}'),
        kept,
      ),
    ).toEqual(['CLOUDFLARE_API_TOKEN must be required: false']);
  });

  it('accepts the input-indexed read alone, and flags any fallback after it', () => {
    expect(readProblems('x: ${{ secrets[inputs.cloudflare-api-token-secret] }}')).toEqual([]);
    expect(
      readProblems(
        'x: ${{ secrets[inputs.cloudflare-api-token-secret] || secrets.CLOUDFLARE_API_TOKEN }}',
      ),
    ).toHaveLength(2);
    expect(
      readProblems("x: ${{ secrets[inputs.cloudflare-account-id-secret] || 'x' }}"),
    ).toHaveLength(1);
  });
});

describe('gco-workers-deploy.yml reads its Cloudflare secrets by a name its caller may set', () => {
  const workflow = load('gco-workers-deploy.yml');

  it.each(Object.entries(SECRET_NAME_INPUTS))(
    '%s: input %s, optional, defaulting to the full name',
    (old, input) => {
      expect(workflow.on.workflow_call?.inputs?.[input]).toMatchObject({
        required: false,
        type: 'string',
        default: FULL_NAMES[old],
      });
    },
  );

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
  // EXPO_TOKEN and SENTRY_AUTH_TOKEN were required until they took their full names, which are optional, so a caller
  // that passes neither gets past the call. Each job that ships before its Sentry step must refuse an empty pair first.
  const workflow = load('gco-mobile-deploy.yml');
  const GUARD_ENV = {
    EXPO_TOKEN: '${{ secrets.EXPO__CI__RW_TOKEN }}',
    SENTRY_AUTH_TOKEN: '${{ secrets.SENTRY__CI__RW_TOKEN }}',
  };
  interface Step {
    name?: string;
    env?: Record<string, string>;
    run?: string;
  }
  const guardOf = (steps: Step[]) =>
    steps.findIndex((s) => s.name === 'Refuse a missing Expo or Sentry token');
  const runGuard = (script: string, env: Record<string, string>) =>
    spawnSync('bash', ['-e', '-c', script], {
      env: { PATH: process.env['PATH'] ?? '', ...env },
      encoding: 'utf-8',
    });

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
