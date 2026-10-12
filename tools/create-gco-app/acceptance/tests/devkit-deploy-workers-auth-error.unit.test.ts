/**
 * UNIT — the `deploy-workers` deploy step names a missing route permission, EXECUTED
 * (reusable production deploy plan, D2 step 5).
 *
 * wrangler uploads the version, then publishes routes with
 * `PUT /accounts/<id>/workers/scripts/<name>/routes`, falling back to
 * `/zones/<id>/workers/routes`. A token without route write gets Cloudflare's
 * authentication error, code 10000, on that call. A refused upload returns the same code,
 * so the step matches the call, not the code. The stub `npx` below prints wrangler
 * 4.124.0's error shape: `A request to the Cloudflare API (<resource>) failed.` followed
 * by the API message and `[code: 10000]`.
 *
 * The step body is read from `action.yml` and run with `bash -e`, as GitHub runs a
 * composite `shell: bash` step.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers/action.yml');
const BOOTSTRAP = /::error::The route publish was refused .*Zone › Workers Routes › Edit/;

interface Step {
  id?: string;
  name?: string;
  run?: string;
}

function deployStep(): string {
  const action = parseYaml(readFileSync(ACTION, 'utf-8')) as { runs: { steps: Step[] } };
  const step = action.runs.steps.find((s) => s.name === 'Deploy to ${{ inputs.environment }}');
  if (step?.run === undefined) throw new Error(`${ACTION}: no deploy step`);
  return step.run;
}

const routeError = (resource: string) =>
  [
    '✘ [ERROR] A request to the Cloudflare API (' + resource + ') failed.',
    '',
    '  Authentication error [code: 10000]',
    '',
  ].join('\n');

let work = '';
beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), 'gco-deploy-auth-'));
});
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

function run(stdout: string, exitCode: number, ndjson = '', dryRun = 'false') {
  const dir = path.join(work, Math.random().toString(36).slice(2));
  const bin = path.join(dir, 'bin');
  const temp = path.join(dir, 'temp');
  mkdirSync(bin, { recursive: true });
  mkdirSync(temp, { recursive: true });
  writeFileSync(path.join(dir, 'stdout.txt'), stdout);
  writeFileSync(path.join(dir, 'ndjson.txt'), ndjson);
  // The stub writes the output file wrangler would, then prints and exits as told.
  writeFileSync(
    path.join(bin, 'npx'),
    [
      '#!/usr/bin/env bash',
      `printf '%s\\n' "$@" > '${dir}/args'`,
      `cat '${dir}/ndjson.txt' >> "$WRANGLER_OUTPUT_FILE_PATH"`,
      `cat '${dir}/stdout.txt' >&2`,
      `exit ${exitCode}`,
      '',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'npx'), 0o755);
  const githubOutput = path.join(dir, 'github-output');
  writeFileSync(githubOutput, '');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: githubOutput,
    CLOUDFLARE_API_TOKEN: 'test-token',
    ENVIRONMENT: 'production',
    WRANGLER_SPEC: 'wrangler@0.0.0-test',
    DRY_RUN: dryRun,
  };
  let code = 0;
  let out = '';
  try {
    out = execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', deployStep()], {
      cwd: dir,
      env,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    if (typeof e.status !== 'number') throw error;
    code = e.status;
    out = e.stdout ?? '';
  }
  return {
    code,
    out,
    temp,
    args: readFileSync(path.join(dir, 'args'), 'utf-8').trim().split('\n'),
  };
}

describe('deploy step: route-publish authentication error', () => {
  it.each([
    ['the script-routes PUT', '/accounts/acc123/workers/scripts/nightale-web-production/routes'],
    ['the zone-routes fallback', '/zones/zone123/workers/routes'],
  ])('%s with code 10000 exits non-zero with the bootstrap instruction', (_label, resource) => {
    const r = run(`Uploaded nightale-web-production\n${routeError(resource)}`, 1);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(BOOTSTRAP);
  });

  it('an upload refused with the same code exits non-zero without it', () => {
    const r = run(routeError('/accounts/acc123/workers/scripts/nightale-web-production'), 1);
    expect(r.code).toBe(1);
    expect(r.out).toContain('[code: 10000]');
    expect(r.out).not.toMatch(BOOTSTRAP);
  });

  it('a route-publish error with another code exits non-zero without it', () => {
    const r = run(
      routeError('/accounts/acc123/workers/scripts/w/routes').replace('10000', '10020'),
      1,
    );
    expect(r.code).toBe(1);
    expect(r.out).not.toMatch(BOOTSTRAP);
  });
});

describe('deploy step: success', () => {
  it('runs the deploy with --env, keeps the output file and exits 0', () => {
    const r = run('Uploaded w\nDeployed w triggers\n', 0, '{"type":"deploy","version_id":"v1"}\n');
    expect(r.code, r.out).toBe(0);
    expect(r.args).toEqual(['--yes', 'wrangler@0.0.0-test', 'deploy', '--env', 'production']);
    // The read-back step reads `${{ runner.temp }}/gco-wrangler-output.ndjson`.
    expect(readFileSync(path.join(r.temp, 'gco-wrangler-output.ndjson'), 'utf-8')).toContain('"version_id":"v1"');
  });
});

describe('deploy step: dry run', () => {
  it('runs the same command with --dry-run into the summary directory', () => {
    const r = run('--dry-run: exiting now.\n', 0, '', 'true');
    expect(r.code, r.out).toBe(0);
    expect(r.args).toEqual([
      '--yes',
      'wrangler@0.0.0-test',
      'deploy',
      '--env',
      'production',
      '--dry-run',
      '--outdir',
      path.join(r.temp, 'gco-wrangler-dry-run'),
    ]);
  });

  it('fails with wrangler when the dry run fails', () => {
    const r = run('✘ [ERROR] Could not resolve "@galanov-and-co/i18n/routing"\n', 1, '', 'true');
    expect(r.code).toBe(1);
    expect(r.out).toContain('Could not resolve');
  });
});

describe('action: a dry run reads no token and calls no Cloudflare API', () => {
  const action = parseYaml(readFileSync(ACTION, 'utf-8')) as {
    inputs: Record<string, { required?: boolean; default?: string }>;
    runs: { steps: (Step & { if?: string; env?: Record<string, string> })[] };
  };

  it('defaults to a real deploy', () => {
    expect(action.inputs['dry-run']).toMatchObject({ required: false, default: 'false' });
  });

  it('skips every step that reads the token except the deploy itself', () => {
    const reading = action.runs.steps.filter((step) =>
      Object.values(step.env ?? {}).some((value) => value.includes('inputs.cloudflare-api-token')),
    );
    expect(reading.map((step) => step.name)).toEqual([
      'Check routes before the deploy',
      'Deploy to ${{ inputs.environment }}',
      'Read back the deployed version',
      'Check routes after the deploy',
    ]);
    for (const step of reading.filter((s) => !s.name?.startsWith('Deploy to'))) {
      expect(step.if, step.name).toBe("inputs.dry-run != 'true'");
    }
  });
});
