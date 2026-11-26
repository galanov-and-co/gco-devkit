/**
 * UNIT — the `deploy-workers` deploy step, EXECUTED: the command it runs for each route
 * guard verdict, and the missing route permission it names (reusable production deploy
 * plan, D2 step 5).
 *
 * When the route guard reads the routes unchanged (`command` = versions), the step runs
 * `wrangler versions upload` and `wrangler versions deploy <id>@100%`, never
 * `wrangler deploy`: that one PUTs the routes even when they are unchanged, and a deploy
 * token without Workers Routes Edit is refused there (gco-platform run 41750120590).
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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const UPLOADED = '0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

// What wrangler writes to its output file for each command, keyed by the stub's
// first two wrangler arguments.
const OUTPUT_ENTRIES: Record<string, string> = {
  'versions upload': `{"type":"version-upload","version":1,"version_id":"${UPLOADED}"}\n`,
  'versions deploy': '{"type":"version-deploy","version":1,"version_traffic":{}}\n',
};

function run(
  stdout: string,
  exitCode: number,
  ndjson = '',
  dryRun = 'false',
  command = 'deploy',
  uploadEntry = true,
  versionsDeployExit = exitCode,
  extraEnv: Record<string, string> = {},
) {
  const dir = path.join(work, Math.random().toString(36).slice(2));
  const bin = path.join(dir, 'bin');
  const temp = path.join(dir, 'temp');
  mkdirSync(bin, { recursive: true });
  mkdirSync(temp, { recursive: true });
  writeFileSync(path.join(dir, 'stdout.txt'), stdout);
  writeFileSync(path.join(dir, 'ndjson.txt'), ndjson);
  writeFileSync(path.join(dir, 'versions upload.txt'), uploadEntry ? (OUTPUT_ENTRIES['versions upload'] ?? '') : '');
  writeFileSync(path.join(dir, 'versions deploy.txt'), OUTPUT_ENTRIES['versions deploy'] ?? '');
  // The stub records each call's arguments on one line, writes the output file wrangler
  // would, then prints and exits as told.
  writeFileSync(
    path.join(bin, 'npx'),
    [
      '#!/usr/bin/env bash',
      `echo "$*" >> '${dir}/args'`,
      `entry='${dir}/'"$3 $4.txt"`,
      `if [[ -f "$entry" ]]; then cat "$entry" >> "$WRANGLER_OUTPUT_FILE_PATH"; else cat '${dir}/ndjson.txt' >> "$WRANGLER_OUTPUT_FILE_PATH"; fi`,
      `cat '${dir}/stdout.txt' >&2`,
      `if [[ "$3 $4" == "versions deploy" ]]; then exit ${versionsDeployExit}; fi`,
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
    COMMAND: command,
    ...extraEnv,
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
    calls: existsSync(path.join(dir, 'args')) ? readFileSync(path.join(dir, 'args'), 'utf-8').trim().split('\n') : [],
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

// `wrangler deploy` writes the Worker's routes; nothing but the `deploy` verdict may run it.
const PLAIN_DEPLOY = /^--yes wrangler@0\.0\.0-test deploy\b/;

describe('deploy step: routes unchanged (command = versions)', () => {
  it('uploads a version and deploys it at 100%, never running wrangler deploy', () => {
    const r = run('Uploaded w\n', 0, '', 'false', 'versions');
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual([
      '--yes wrangler@0.0.0-test versions upload --env production',
      `--yes wrangler@0.0.0-test versions deploy ${UPLOADED}@100% --env production --yes`,
    ]);
    expect(r.calls.filter((call) => PLAIN_DEPLOY.test(call))).toEqual([]);
    // The read-back step reads `${{ runner.temp }}/gco-wrangler-output.ndjson`.
    const output = readFileSync(path.join(r.temp, 'gco-wrangler-output.ndjson'), 'utf-8');
    expect(output).toContain('"type":"version-upload"');
    expect(output).toContain('"type":"version-deploy"');
  });

  it('a failed versions deploy fails the step', () => {
    const r = run('Uploaded w\n', 0, '', 'false', 'versions', true, 1);
    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(2);
  });

  it('a refused upload stops before the versions deploy', () => {
    const r = run(routeError('/accounts/acc123/workers/scripts/w'), 1, '', 'false', 'versions');
    expect(r.code).toBe(1);
    expect(r.calls).toEqual(['--yes wrangler@0.0.0-test versions upload --env production']);
  });

  it('an upload that wrote no version id deploys nothing', () => {
    const r = run('Uploaded w\n', 0, '', 'false', 'versions', false);
    expect(r.code).toBe(1);
    expect(r.out).toContain('::error::wrangler versions upload wrote no version id');
    expect(r.calls).toEqual(['--yes wrangler@0.0.0-test versions upload --env production']);
  });
});

describe('deploy step: routes or migrations to write (command = deploy)', () => {
  it('runs wrangler deploy with --env, keeps the output file and exits 0', () => {
    const r = run('Uploaded w\nDeployed w triggers\n', 0, '{"type":"deploy","version_id":"v1"}\n');
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual(['--yes wrangler@0.0.0-test deploy --env production']);
    // The read-back step reads `${{ runner.temp }}/gco-wrangler-output.ndjson`.
    expect(readFileSync(path.join(r.temp, 'gco-wrangler-output.ndjson'), 'utf-8')).toContain('"version_id":"v1"');
  });
});

describe('deploy step: no verdict', () => {
  it.each([[''], ['Deploy']])('command %j fails without calling wrangler', (command) => {
    const r = run('Uploaded w\n', 0, '', 'false', command);
    expect(r.code).toBe(1);
    expect(r.out).toContain('::error::The route guard chose no deploy command');
    expect(r.calls).toEqual([]);
  });
});

describe('deploy step: dry run', () => {
  // `deploy --dry-run` calls no API, so it writes no route; it is the one plain `deploy` outside the
  // deploy verdict.
  it('runs wrangler deploy with --dry-run into the summary directory', () => {
    const r = run('--dry-run: exiting now.\n', 0, '', 'true', '');
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual([
      `--yes wrangler@0.0.0-test deploy --env production --dry-run --outdir ${path.join(r.temp, 'gco-wrangler-dry-run')}`,
    ]);
  });

  it('fails with wrangler when the dry run fails', () => {
    const r = run('✘ [ERROR] Could not resolve "@galanov-and-co/i18n/routing"\n', 1, '', 'true', '');
    expect(r.code).toBe(1);
    expect(r.out).toContain('Could not resolve');
  });
});

// An SSR release (gco-devkit#739): the "Choose the Worker config" step hands the deploy
// dist/<env>/server/wrangler.json, which the adapter flattened for that environment. Every call reads it
// with --config and no --env: --env on that file names the Worker <name>-<env>-<env> (wrangler 4.164.0).
describe('deploy step: an SSR release deploys its own config, with no --env', () => {
  const CONFIG = 'dist/production/server/wrangler.json';
  const ssr = { WRANGLER_CONFIG: CONFIG };

  it('deploy', () => {
    const r = run('Uploaded w\n', 0, '{"type":"deploy","version_id":"v1"}\n', 'false', 'deploy', true, 0, ssr);
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual([`--yes wrangler@0.0.0-test deploy --config ${CONFIG}`]);
  });

  it('versions upload and versions deploy', () => {
    const r = run('Uploaded w\n', 0, '', 'false', 'versions', true, 0, ssr);
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual([
      `--yes wrangler@0.0.0-test versions upload --config ${CONFIG}`,
      `--yes wrangler@0.0.0-test versions deploy ${UPLOADED}@100% --config ${CONFIG} --yes`,
    ]);
  });

  it('dry run', () => {
    const r = run('--dry-run: exiting now.\n', 0, '', 'true', '', true, 0, ssr);
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual([
      `--yes wrangler@0.0.0-test deploy --config ${CONFIG} --dry-run --outdir ${path.join(r.temp, 'gco-wrangler-dry-run')}`,
    ]);
  });

  it('an empty config output is the static path, --env as before', () => {
    const r = run('Uploaded w\n', 0, '', 'false', 'deploy', true, 0, { WRANGLER_CONFIG: '' });
    expect(r.calls).toEqual(['--yes wrangler@0.0.0-test deploy --env production']);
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
