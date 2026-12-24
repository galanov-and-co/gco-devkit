/**
 * Which jobs the scaffolded `release.yml` runs, and over which paths, for EVERY set of
 * components a release can contain.
 *
 * A mobile app ships no release archive or image, so the upload matrix and the staging dispatch
 * exclude its path. Gated on
 * `releases_created` alone, a mobile-only release ran the upload as one job with an empty
 * `matrix.path`, and the reusable failed with "Cannot determine service type for :" (nightale
 * runs 37200196952 and 38129043837, fixed there by galanov-and-co/nightale#295).
 *
 * Each case renders the template and evaluates the jobs' `if:` and matrix expressions with
 * `@actions/expressions`. What this file models, and nothing more:
 * - the status functions the rendered workflow uses: `always()`, and `success()`, true when
 *   every job in the job's `needs` succeeded. Any other status function is unknown to the
 *   parser, so an `if:` that uses one fails to evaluate;
 * - an `if:` that names no status function as `success() && (<if>)`;
 * - a matrix left empty by its excludes as ONE job with an empty `matrix.path`;
 * - the staging deploy's paths as what its dispatch step's own script, run under bash with a
 *   fake `gh`, sends to `deploy-staging.yml`;
 * - `migrate-d1-staging`'s D1s as the `migrations-path` of each apply step whose own `if:` holds;
 * - every job that starts as succeeding, except where a case sets the result of
 *   `migrate-d1-staging` to `failure` or `cancelled`.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { renderTemplate } from './template.js';
import { fixtureContext } from './template-fixture.js';
import type { Component } from './template.js';
import type { DatabaseResource } from '../manifest/read.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.resolve(__dirname, '../../templates/.github/workflows/common/release.yml.eta');

type Result = 'success' | 'failure' | 'cancelled' | 'skipped';

interface JobState {
  result: Result;
  outputs?: Record<string, string>;
}

interface Step {
  uses?: string;
  if?: string;
  with?: Record<string, string>;
  run?: string;
  env?: Record<string, string>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  strategy?: { matrix?: { path?: string; exclude?: { path?: string }[] } };
  steps?: Step[];
}

type Jobs = Record<string, Job | undefined>;

const STATUS_FUNCTION = /\b(always|success|failure|cancelled)\s*\(/i;

/** The modelled status functions, for a job whose `needs` ended in `results`. */
function statusFunctions(results: Result[]) {
  const status = (name: string, value: boolean) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: (): data.ExpressionData => new data.BooleanData(value),
  });
  return [
    status('always', true),
    status('success', results.every((r) => r === 'success')),
  ];
}

function bare(source: string): string {
  return source.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
}

/** Evaluates one expression against `needs`; a function the expression reaches that throws, throws. */
function evaluate(source: string, needs: Record<string, JobState>): data.ExpressionData {
  const functions = statusFunctions(Object.values(needs).map((n) => n.result));
  const parsed = new Parser(new Lexer(bare(source)).lex().tokens, ['needs'], functions).parse();
  const context = new data.Dictionary({
    key: 'needs',
    value: JSON.parse(JSON.stringify(needs), data.reviver) as data.ExpressionData,
  });
  return new Evaluator(parsed, context, new Map(functions.map((f) => [f.name, f]))).evaluate();
}

/** Truthiness as modelled: false, 0, NaN, '' and null are falsy, everything else truthy. */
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

/** The job's `needs` context: its declared needs only. */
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

/**
 * Whether the job starts. A job the template did not emit never does. An `if:` naming no
 * status function is modelled as `success() && (<if>)`.
 */
function starts(job: Job | undefined, state: Record<string, JobState>): job is Job {
  if (job === undefined) return false;
  const condition =
    job.if === undefined
      ? 'success()'
      : STATUS_FUNCTION.test(job.if)
        ? job.if
        : `success() && (${bare(job.if)})`;
  return truthy(evaluate(condition, needsOf(job, state)));
}

/**
 * The `matrix.path` values started. A matrix left empty by its excludes is modelled as ONE
 * job with an empty `matrix.path` — the defect this file exists for.
 */
function matrixPaths(job: Job, state: Record<string, JobState>): string[] {
  const source = job.strategy?.matrix?.path;
  if (source === undefined) throw new Error('job has no matrix.path');
  const expanded = evaluate(source, needsOf(job, state));
  if (expanded.kind !== data.Kind.Array) throw new Error(`matrix.path is not an array: ${source}`);
  const excluded = new Set((job.strategy?.matrix?.exclude ?? []).map((e) => e.path));
  const paths = expanded
    .values()
    .map((v) => v.coerceString())
    .filter((p) => !excluded.has(p));
  return paths.length === 0 ? [''] : paths;
}

/**
 * The paths a dispatch job sends to `deploy-staging.yml`: its own `run:` body EXECUTED under bash,
 * its env taken from the step (`${{ needs.release.outputs.paths_released }}` read from `state`), with
 * a fake `gh` on PATH that records its arguments. `none` when it dispatches nothing.
 */
function dispatchedPaths(job: Job, state: Record<string, JobState>): string {
  const step = (job.steps ?? []).find((s) => (s.run ?? '').includes('gh workflow run'));
  if (step?.run === undefined) throw new Error('the job has no matrix and no dispatch step');
  const scratch = mkdtempSync(path.join(tmpdir(), 'release-gates-dispatch-'));
  try {
    const record = path.join(scratch, 'gh-args');
    writeFileSync(path.join(scratch, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${record}'\n`);
    chmodSync(path.join(scratch, 'gh'), 0o755);
    writeFileSync(path.join(scratch, 'step.sh'), step.run);
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(step.env ?? {})) {
      // Only `needs.*` is modelled; the `github` context the step reads is a fixed stand-in.
      const github: Record<string, string> = {
        '${{ github.token }}': 'token',
        '${{ github.repository }}': 'owner/app',
        '${{ github.sha }}': 'release-commit',
      };
      env[name] = github[value] ?? (value.startsWith("${{") ? evaluate(value, needsOf(job, state)).coerceString() : value);
    }
    const result = spawnSync('bash', ['--noprofile', '--norc', path.join(scratch, 'step.sh')], {
      encoding: 'utf8',
      env: { ...env, PATH: `${scratch}:${process.env['PATH'] ?? ''}` },
    });
    if (result.status !== 0) throw new Error(`the dispatch step failed: ${result.stderr}`);
    let args: string[];
    try {
      args = readFileSync(record, 'utf8').trim().split('\n');
    } catch {
      return 'none';
    }
    const field = args.find((a) => a.startsWith('paths='));
    // Dispatched on `main` with the release run's own commit: `main` may have moved since.
    if (
      args.slice(0, 3).join(' ') !== 'workflow run deploy-staging.yml' ||
      !args.join(' ').includes('--ref main') ||
      !args.includes('sha=release-commit') ||
      field === undefined
    ) {
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    }
    return JSON.stringify(JSON.parse(field.slice('paths='.length)));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The D1 packages the migration job applies: each apply step's path, when the step's own `if:` holds. */
function migratedPaths(job: Job, state: Record<string, JobState>): string[] {
  return (job.steps ?? [])
    .filter((s) => s.uses?.includes('/apply-d1-migrations@'))
    .filter((s) => s.if === undefined || truthy(evaluate(s.if, needsOf(job, state))))
    .map((s) => s.with?.['migrations-path'] ?? '');
}

/**
 * One release run, job by job in `needs` order: `absent`, `skipped`, `runs`, the matrix paths
 * a matrix job starts, or the result `ended` sets for a job that starts. A job that starts
 * and is not in `ended` succeeds, so a gate that wrongly admits one shows up as a wrong
 * matrix rather than hiding behind a dependent's skip.
 */
function simulate(jobs: Jobs, release: JobState, ended: Partial<Record<string, Result>> = {}): string {
  const state: Record<string, JobState> = { release };
  const cells: string[] = [];
  for (const [name, label] of [
    ['upload-release-artifacts', 'upload'],
    ['migrate-d1-staging', 'migrate'],
    ['deploy-staging', 'deploy'],
  ] as const) {
    const job = jobs[name];
    const started = starts(job, state);
    const result: Result = started ? (ended[name] ?? 'success') : 'skipped';
    state[name] = { result };
    const cell =
      job === undefined
        ? 'absent'
        : !started
          ? 'skipped'
          : result !== 'success'
            ? result
            : job.strategy?.matrix?.path !== undefined
              ? JSON.stringify(matrixPaths(job, state))
              : name === 'deploy-staging'
                ? dispatchedPaths(job, state)
                : name === 'migrate-d1-staging'
                  ? JSON.stringify(migratedPaths(job, state))
                  : 'runs';
    cells.push(`${label}=${cell}`);
  }
  return cells.join(' ');
}

/** Every subset of `items`, the empty one included. */
function subsets<T>(items: readonly T[]): T[][] {
  return items.reduce<T[][]>((acc, item) => [...acc, ...acc.map((s) => [...s, item])], [[]]);
}

function releaseOf(paths: string[]): JobState {
  return {
    result: 'success',
    outputs: {
      releases_created: paths.length > 0 ? 'true' : 'false',
      paths_released: JSON.stringify(paths),
    },
  };
}

interface Workflow {
  permissions?: Record<string, string>;
  jobs: Jobs;
}

async function renderWorkflow(
  set: ComponentSet,
  mutate: (yaml: string) => string = (y) => y,
): Promise<Workflow> {
  const rendered = await renderTemplate(TEMPLATE, {
    ...fixtureContext,
    components: set.components,
    databases: set.databases,
  });
  return parseYaml(mutate(rendered)) as Workflow;
}

async function renderJobs(set: ComponentSet, mutate: (yaml: string) => string = (y) => y): Promise<Jobs> {
  return (await renderWorkflow(set, mutate)).jobs;
}

/** Whether the product has a component that is not a mobile app, or no mobile app at all. */
function shipsArtifacts(set: ComponentSet): boolean {
  return set.components.some((c) => c.type !== 'mobile') || !set.components.some((c) => c.type === 'mobile');
}

/**
 * What every release subset should do, against what the rendered jobs do. With
 * `migrateResult`, a `migrate-d1-staging` that starts ends in that result.
 */
function table(
  set: ComponentSet,
  jobs: Jobs,
  migrateResult: 'failure' | 'cancelled' | undefined = undefined,
): { outcomes: string[]; expected: string[] } {
  const d1s = set.databases.filter((db) => db.type === 'd1');
  const ended = migrateResult === undefined ? {} : { 'migrate-d1-staging': migrateResult };
  const outcomes: string[] = [];
  const expected: string[] = [];
  for (const released of subsets(set.components)) {
    const label = `[${released.map((c) => c.path).join(', ')}]`;
    outcomes.push(`${label} ${simulate(jobs, releaseOf(released.map((c) => c.path)), ended)}`);
    const shipped = released.filter((c) => c.type !== 'mobile').map((c) => c.path);
    // A product of mobile apps alone renders no artifact jobs at all.
    const artifacts = !shipsArtifacts(set) ? 'absent' : shipped.length > 0 ? JSON.stringify(shipped) : 'skipped';
    // A D1 is migrated when the release names a worker that binds it, or the D1's own path, by exact path. D1
    // paths are not release packages, so among these subsets only a binding worker starts a migration.
    const bound = d1s.filter((db) => released.some((c) => c.bindings?.some((b) => b.kind === 'd1' && b.to === db.name)));
    const migrates = bound.length > 0;
    const migrated = JSON.stringify(bound.flatMap((db) => db.schemas.map(() => db.path)));
    const migrate = d1s.length === 0 ? 'absent' : migrates ? (migrateResult ?? migrated) : 'skipped';
    // A migration that started and did not succeed holds the staging deploy back.
    const deploy = migrates && migrateResult !== undefined && artifacts !== 'absent' ? 'skipped' : artifacts;
    expected.push(`${label} upload=${artifacts} migrate=${migrate} deploy=${deploy}`);
  }
  return { outcomes, expected };
}

interface ComponentSet {
  readonly name: string;
  readonly components: Component[];
  readonly databases: DatabaseResource[];
}

const SETS: ComponentSet[] = [
  {
    name: 'no mobile',
    components: [
      { name: 'web', type: 'website', path: 'website/web' },
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
    ],
    databases: [],
  },
  {
    name: 'one mobile + web',
    components: [
      { name: 'web', type: 'website', path: 'website/web' },
      { name: 'app', type: 'mobile', path: 'mobile/app' },
    ],
    databases: [],
  },
  {
    name: 'several mobile + api + web, with a D1 database',
    components: [
      { name: 'web', type: 'website', path: 'website/web' },
      { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] },
      { name: 'svc', type: 'go', path: 'server/svc' },
      { name: 'rider', type: 'mobile', path: 'mobile/rider' },
      { name: 'driver', type: 'mobile', path: 'mobile/driver' },
    ],
    databases: [{ type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] }],
  },
  {
    name: 'mobile only',
    components: [{ name: 'app', type: 'mobile', path: 'mobile/app' }],
    databases: [],
  },
  {
    name: 'mobile only, with a D1 database',
    components: [{ name: 'app', type: 'mobile', path: 'mobile/app' }],
    databases: [{ type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] }],
  },
  {
    // A released path that merely STARTS WITH a migration path must not start migrations.
    name: 'a component whose path extends a worker path, with a D1 database',
    components: [
      { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] },
      { name: 'api-v2', type: 'website', path: 'edge/workers/api-v2' },
    ],
    databases: [{ type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] }],
  },
  {
    name: 'workers binding no D1, one, the other and both, beside a D1 nobody binds',
    components: [
      { name: 'web', type: 'worker', path: 'edge/workers/web' },
      { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] },
      { name: 'log', type: 'worker', path: 'edge/workers/log', bindings: [{ kind: 'd1', to: 'audit' }] },
      {
        name: 'all',
        type: 'worker',
        path: 'edge/workers/all',
        bindings: [
          { kind: 'd1', to: 'audit' },
          { kind: 'd1', to: 'main' },
        ],
      },
    ],
    databases: [
      { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public', 'billing'] },
      { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: ['public'] },
      { type: 'd1', name: 'spare', path: 'edge/d1/spare', schemas: ['public'] },
    ],
  },
  {
    name: 'no components yet',
    components: [],
    databases: [],
  },
];

describe.each(SETS)('release.yml for $name', (set) => {
  it('uploads and deploys exactly the non-mobile paths of every release, and migrates only the D1s a released worker binds', async () => {
    const { outcomes, expected } = table(set, await renderJobs(set));
    expect(outcomes).toEqual(expected);
  });

  it.each(['failure', 'cancelled'] as const)(
    'holds the staging deploy back for every release whose migration ends in %s',
    async (result) => {
      const { outcomes, expected } = table(set, await renderJobs(set), result);
      expect(outcomes).toEqual(expected);
    },
  );

  it('grants `packages: write` exactly when the product ships artifacts', async () => {
    const { permissions } = await renderWorkflow(set);
    expect(permissions?.['packages']).toBe(shipsArtifacts(set) ? 'write' : undefined);
  });

  it.each(['failure', 'cancelled'] as const)(
    'skips every downstream job, without an expression error, when `release` ends in %s',
    async (result) => {
      const jobs = await renderJobs(set);
      const none = ['upload', 'migrate', 'deploy']
        .map((label) => {
          const name = { upload: 'upload-release-artifacts', migrate: 'migrate-d1-staging', deploy: 'deploy-staging' }[label];
          return `${label}=${jobs[name ?? ''] === undefined ? 'absent' : 'skipped'}`;
        })
        .join(' ');
      const outcomes: string[] = [];
      const expected: string[] = [];
      for (const released of subsets(set.components)) {
        const paths = released.map((c) => c.path);
        for (const [written, outputs] of [
          ['empty outputs', { releases_created: '', paths_released: '' }],
          ['outputs written', releaseOf(paths).outputs],
        ] as const) {
          const label = `[${paths.join(', ')}] ${written}`;
          outcomes.push(`${label} ${simulate(jobs, { result, outputs: { ...outputs } })}`);
          expected.push(`${label} ${none}`);
        }
      }
      expect(outcomes).toEqual(expected);
    },
  );
});

describe('release.yml D1 migrations', () => {
  it('migrates a D1 whose own path is released, every schema, and no other', async () => {
    const set = SETS.find((s) => s.name.startsWith('workers binding'));
    if (set === undefined) throw new Error('fixture set missing');
    expect(simulate(await renderJobs(set), releaseOf(['edge/d1/main']))).toContain(
      'migrate=["edge/d1/main","edge/d1/main"]',
    );
  });
});

describe('the status-function model', () => {
  it('sees the implicit success(): deploy-staging with always() replaced by true goes red', async () => {
    // Mutant: without always(), deploy-staging is modelled with the implicit success() and
    // skips whenever migrate-d1-staging skipped — every release that names no worker. A model
    // that evaluated the `if:` bare would not notice.
    const set = SETS.find((s) => s.name.startsWith('several mobile'));
    if (set === undefined) throw new Error('fixture set missing');
    const mutant = await renderJobs(set, (yaml) => yaml.replace('always() &&', 'true &&'));
    expect(mutant['deploy-staging']?.if).not.toMatch(STATUS_FUNCTION);

    const { outcomes, expected } = table(set, mutant);
    expect(outcomes).not.toEqual(expected);
    expect(outcomes).toContain(
      '[website/web] upload=["website/web"] migrate=skipped deploy=skipped',
    );
    expect(expected).toContain(
      '[website/web] upload=["website/web"] migrate=skipped deploy=["website/web"]',
    );
  });

  it.each(['failure()', 'cancelled()'])('refuses an `if:` that uses the unmodelled %s', (fn) => {
    expect(() => starts({ needs: 'release', if: `${fn} && true` }, { release: releaseOf([]) })).toThrow(
      /Unrecognized function/,
    );
  });
});

describe('release.yml upload gate', () => {
  it('stays the bare releases_created gate when the product has no mobile component', async () => {
    const set = SETS[0];
    if (set === undefined) throw new Error('fixture set missing');
    expect((await renderJobs(set))['upload-release-artifacts']?.if).toBe(
      "needs.release.outputs.releases_created == 'true'",
    );
  });

  it('names each non-mobile path by exact array membership, never a substring of the JSON text', async () => {
    // `contains()` on the raw `paths_released` string is a substring test: a release of
    // `mobile/app` alone would match a component at `mobile/ap`. Membership in the parsed
    // array cannot.
    const jobs = await renderJobs({
      name: 'substring',
      components: [
        { name: 'ap', type: 'website', path: 'mobile/ap' },
        { name: 'app', type: 'mobile', path: 'mobile/app' },
      ],
      databases: [],
    });
    expect(starts(jobs['upload-release-artifacts'], { release: releaseOf(['mobile/app']) })).toBe(false);
  });
});
