/**
 * The order the scaffolded `deploy-staging.yml` deploys a dispatch's paths in (RFC V5).
 *
 * A caller's binding names a host's script and class, so within one dispatch every host deploys before any caller
 * of a host. Each case renders the template and evaluates its jobs' `if:` and matrix expressions with
 * `@actions/expressions`; the split job's own `run:` body runs under bash with its rendered env, so its `jq` is what
 * decides the lists. What this file models, and nothing more:
 * - `always()`, and `success()`, true when every job in the job's `needs` succeeded; an `if:` that names no status
 *   function is `success() && (<if>)`. Any other status function is unknown to the parser and fails the evaluation;
 * - the `github.ref` and `inputs` contexts, and `needs` with each needed job's result and outputs;
 * - a matrix job that starts on an empty list as ONE job with an empty `matrix.path`, the defect an `if:` on the list
 *   exists to prevent;
 * - every job that starts as succeeding, except a `hosts` job a case ends in `failure` or `cancelled`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { renderTemplate } from './template.js';
import { fixtureContext } from './template-fixture.js';
import type { Component } from './template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.resolve(__dirname, '../../templates/.github/workflows/common/deploy-staging.yml.eta');

type Result = 'success' | 'failure' | 'cancelled' | 'skipped';

interface JobState {
  result: Result;
  outputs?: Record<string, string>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  outputs?: Record<string, string>;
  strategy?: { 'fail-fast'?: boolean; matrix?: { path?: string } };
  steps?: { id?: string; run?: string; env?: Record<string, string> }[];
  uses?: string;
  permissions?: Record<string, string>;
  with?: Record<string, string>;
  secrets?: string;
}

type Jobs = Record<string, Job | undefined>;

const STATUS_FUNCTION = /\b(always|success|failure|cancelled)\s*\(/i;

function bare(source: string): string {
  return source.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
}

interface Run {
  ref: string;
  paths: string[];
}

function evaluate(source: string, run: Run, needs: Record<string, JobState>): data.ExpressionData {
  const results = Object.values(needs).map((n) => n.result);
  const status = (name: string, value: boolean) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: (): data.ExpressionData => new data.BooleanData(value),
  });
  const functions = [status('always', true), status('success', results.every((r) => r === 'success'))];
  const parsed = new Parser(new Lexer(bare(source)).lex().tokens, ['needs', 'github', 'inputs'], functions).parse();
  const context = new data.Dictionary(
    { key: 'needs', value: JSON.parse(JSON.stringify(needs), data.reviver) as data.ExpressionData },
    { key: 'github', value: new data.Dictionary({ key: 'ref', value: new data.StringData(run.ref) }) },
    { key: 'inputs', value: new data.Dictionary({ key: 'paths', value: new data.StringData(JSON.stringify(run.paths)) }) },
  );
  return new Evaluator(parsed, context, new Map(functions.map((f) => [f.name, f]))).evaluate();
}

function truthy(value: data.ExpressionData): boolean {
  switch (value.kind) {
    case data.Kind.Null:
      return false;
    case data.Kind.Boolean:
      return value.value;
    case data.Kind.Number:
      return value.value !== 0 && !Number.isNaN(value.value);
    case data.Kind.String:
      return value.value.length > 0;
    default:
      return true;
  }
}

function needsOf(job: Job, state: Record<string, JobState>): Record<string, JobState> {
  const names = job.needs === undefined ? [] : [job.needs].flat();
  return Object.fromEntries(
    names.map((n) => {
      const s = state[n];
      if (s === undefined) throw new Error(`need "${n}" has not been decided`);
      return [n, s];
    }),
  );
}

function starts(job: Job, run: Run, state: Record<string, JobState>): boolean {
  const condition =
    job.if === undefined ? 'success()' : STATUS_FUNCTION.test(job.if) ? job.if : `success() && (${bare(job.if)})`;
  return truthy(evaluate(condition, run, needsOf(job, state)));
}

/** The `matrix.path` values a started matrix job runs; an empty list runs ONE job with an empty path. */
function matrixPaths(job: Job, run: Run, state: Record<string, JobState>): string[] {
  const source = job.strategy?.matrix?.path;
  if (source === undefined) throw new Error('job has no matrix.path');
  const expanded = evaluate(source, run, needsOf(job, state));
  if (expanded.kind !== data.Kind.Array) throw new Error(`matrix.path is not an array: ${source}`);
  const paths = expanded.values().map((v) => v.coerceString());
  return paths.length === 0 ? [''] : paths;
}

/** The split job's outputs: its step's `run:` executed under bash, its env rendered, `$GITHUB_OUTPUT` read back. */
function splitOutputs(job: Job, run: Run): Record<string, string> {
  const step = (job.steps ?? []).find((s) => s.id === 'split');
  if (step?.run === undefined) throw new Error('the split job has no split step');
  const scratch = mkdtempSync(path.join(tmpdir(), 'deploy-staging-split-'));
  try {
    const output = path.join(scratch, 'output');
    writeFileSync(output, '');
    writeFileSync(path.join(scratch, 'step.sh'), step.run);
    const env: Record<string, string> = { GITHUB_OUTPUT: output, PATH: process.env['PATH'] ?? '' };
    for (const [name, value] of Object.entries(step.env ?? {})) {
      env[name] = value.startsWith('${{') ? evaluate(value, run, {}).coerceString() : value;
    }
    const result = spawnSync('bash', ['--noprofile', '--norc', path.join(scratch, 'step.sh')], { encoding: 'utf8', env });
    if (result.status !== 0) throw new Error(`the split step failed: ${result.stderr}`);
    const written = Object.fromEntries(
      readFileSync(output, 'utf8')
        .trim()
        .split('\n')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    // The job's outputs map its step's outputs by name.
    return Object.fromEntries(
      Object.entries(job.outputs ?? {}).map(([name, expr]) => {
        const match = /^\$\{\{\s*steps\.split\.outputs\.([\w-]+)\s*\}\}$/.exec(expr);
        if (match === null) throw new Error(`unexpected output expression ${expr}`);
        return [name, written[match[1]!] ?? ''];
      }),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * One dispatch, job by job in `needs` order: `absent`, `skipped`, the paths a matrix job starts, or the result `ended`
 * sets for a job that starts.
 */
function simulate(jobs: Jobs, run: Run, ended: Partial<Record<string, Result>> = {}): string {
  const state: Record<string, JobState> = {};
  const cells: string[] = [];
  for (const name of ['split', 'hosts', 'callers', 'rest', 'deploy']) {
    const job = jobs[name];
    if (job === undefined) continue;
    const started = starts(job, run, state);
    const result: Result = started ? (ended[name] ?? 'success') : 'skipped';
    if (name === 'split') {
      state[name] = { result, outputs: started ? splitOutputs(job, run) : {} };
      cells.push(`split=${started ? 'runs' : 'skipped'}`);
      continue;
    }
    state[name] = { result };
    cells.push(`${name}=${!started ? 'skipped' : result !== 'success' ? result : JSON.stringify(matrixPaths(job, run, state))}`);
  }
  return cells.join(' ');
}

async function renderJobs(components: Component[], mutate: (yaml: string) => string = (y) => y): Promise<Jobs> {
  const rendered = await renderTemplate(TEMPLATE, { ...fixtureContext, components, databases: [] });
  return (parseYaml(mutate(rendered)) as { jobs: Jobs }).jobs;
}

const tenant: Component = { name: 'tenant', type: 'worker', path: 'edge/workers/tenant', role: 'durable-object', classes: ['Tenant'] };
const ledger: Component = { name: 'ledger', type: 'worker', path: 'edge/workers/ledger', role: 'durable-object', classes: ['Ledger'], i18n: true };
const api: Component = {
  name: 'api',
  type: 'worker',
  path: 'edge/workers/api',
  bindings: [{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }],
};
const audit: Component = {
  name: 'audit',
  type: 'worker',
  path: 'edge/workers/audit',
  bindings: [
    { kind: 'worker', to: 'gateway' },
    { kind: 'durable-object', to: 'ledger', class: 'Ledger' },
  ],
};
// A service binding to an HTTP worker is not a caller of a host.
const gateway: Component = { name: 'gateway', type: 'worker', path: 'edge/workers/gateway', bindings: [{ kind: 'worker', to: 'web' }] };
const web: Component = { name: 'web', type: 'website', path: 'website/web' };

const WITH_HOSTS = [web, tenant, ledger, api, audit, gateway];
const MAIN = 'refs/heads/main';

describe('deploy-staging.yml with hosts: every host before any caller of a host (V5)', () => {
  it.each([
    ['only callers', ['edge/workers/api', 'edge/workers/audit'], {}, 'split=runs hosts=skipped callers=["edge/workers/api","edge/workers/audit"] rest=skipped'],
    ['only hosts', ['edge/workers/tenant', 'edge/workers/ledger'], {}, 'split=runs hosts=["edge/workers/tenant","edge/workers/ledger"] callers=skipped rest=skipped'],
    ['only other paths', ['website/web', 'edge/workers/gateway'], {}, 'split=runs hosts=skipped callers=skipped rest=["website/web","edge/workers/gateway"]'],
    [
      'hosts, callers and the rest',
      ['website/web', 'edge/workers/api', 'edge/workers/tenant', 'edge/workers/gateway', 'edge/workers/audit', 'edge/workers/ledger'],
      {},
      'split=runs hosts=["edge/workers/tenant","edge/workers/ledger"] callers=["edge/workers/api","edge/workers/audit"] rest=["website/web","edge/workers/gateway"]',
    ],
    [
      'a failing host',
      ['website/web', 'edge/workers/api', 'edge/workers/tenant'],
      { hosts: 'failure' },
      'split=runs hosts=failure callers=skipped rest=["website/web"]',
    ],
    [
      'a cancelled host',
      ['website/web', 'edge/workers/api', 'edge/workers/tenant'],
      { hosts: 'cancelled' },
      'split=runs hosts=cancelled callers=skipped rest=["website/web"]',
    ],
    ['no path', [], {}, 'split=runs hosts=skipped callers=skipped rest=skipped'],
  ] as const)('%s', async (_label, paths, ended, expected) => {
    const jobs = await renderJobs(WITH_HOSTS);
    expect(simulate(jobs, { ref: MAIN, paths: [...paths] }, ended)).toBe(expected);
  });

  it('deploys nothing on a ref other than main', async () => {
    const jobs = await renderJobs(WITH_HOSTS);
    expect(simulate(jobs, { ref: 'refs/heads/feature', paths: ['edge/workers/api', 'edge/workers/tenant'] })).toBe(
      'split=skipped hosts=skipped callers=skipped rest=skipped',
    );
  });

  it('runs the callers after the hosts, keeps fail-fast off and deploys each list through the staging reusable', async () => {
    const jobs = await renderJobs(WITH_HOSTS);
    expect(Object.keys(jobs)).toEqual(['split', 'hosts', 'callers', 'rest']);
    expect(jobs['callers']?.needs).toEqual(['split', 'hosts']);
    expect(jobs['rest']?.needs).toEqual(['split']);
    for (const name of ['hosts', 'callers', 'rest']) {
      expect(jobs[name]?.strategy?.['fail-fast'], name).toBe(false);
      expect(jobs[name]?.uses, name).toBe('galanov-and-co/gco-devkit/.github/workflows/gco-release-deploy-staging.yml@v1');
      expect(jobs[name]?.permissions, name).toEqual({ contents: 'read', packages: 'read', 'id-token': 'write' });
      expect(jobs[name]?.with, name).toMatchObject({
        'service-path': '${{ matrix.path }}',
        sha: '${{ inputs.sha }}',
        environment: 'stg',
      });
      expect(jobs[name]?.with?.['verify-url'], name).toBe(jobs['hosts']?.with?.['verify-url']);
      expect(jobs[name]?.secrets, name).toBe('inherit');
    }
  });

  it('sees a callers gate without always(): it would skip the callers whenever no host was released', async () => {
    const mutant = await renderJobs(WITH_HOSTS, (yaml) => yaml.replace('always() &&', 'true &&'));
    expect(simulate(mutant, { ref: MAIN, paths: ['edge/workers/api'] })).toBe(
      'split=runs hosts=skipped callers=skipped rest=skipped',
    );
  });

  it('sees a list gate dropped: a job on an empty list runs one job with an empty path', async () => {
    const mutant = await renderJobs(WITH_HOSTS, (yaml) => yaml.replace("if: needs.split.outputs.hosts != '[]'", "if: github.ref == 'refs/heads/main'"));
    expect(simulate(mutant, { ref: MAIN, paths: ['website/web'] })).toBe(
      'split=runs hosts=[""] callers=skipped rest=["website/web"]',
    );
  });
});

describe('deploy-staging.yml without a host', () => {
  it('deploys every path in the one matrix, as before', async () => {
    const jobs = await renderJobs([web, gateway, { name: 'api', type: 'worker', path: 'edge/workers/api' }]);
    expect(Object.keys(jobs)).toEqual(['deploy']);
    expect(simulate(jobs, { ref: MAIN, paths: ['website/web', 'edge/workers/api'] })).toBe(
      'deploy=["website/web","edge/workers/api"]',
    );
    expect(simulate(jobs, { ref: 'refs/heads/feature', paths: ['website/web'] })).toBe('deploy=skipped');
  });
});
