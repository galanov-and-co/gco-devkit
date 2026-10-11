/**
 * Which jobs the scaffolded `release.yml` runs, and over which paths, for EVERY set of
 * components a release can contain.
 *
 * A mobile app ships no release archive or image, so both matrices exclude its path. A
 * matrix whose excludes remove every entry does not skip: GitHub runs it as one job with an
 * empty `matrix.path`, and the reusable fails with "Cannot determine service type for :".
 * Gated on `releases_created` alone, every mobile-only release went red that way
 * (nightale runs 37200196952 and 38129043837, fixed there by galanov-and-co/nightale#295).
 *
 * Each case renders the template, evaluates the jobs' real `if:` and matrix expressions with
 * GitHub's own expression evaluator (`@actions/expressions`), then expands the matrix the way
 * the runner does, empty-after-exclude included. The evaluator leaves the status functions to
 * its host, so they are supplied here from the job's `needs` results — and, as on GitHub, an
 * `if:` that names none of them is evaluated as `success() && (<if>)`.
 */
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

interface Job {
  needs?: string | string[];
  if?: string;
  strategy?: { matrix?: { path?: string; exclude?: { path?: string }[] } };
}

type Jobs = Record<string, Job | undefined>;

const STATUS_FUNCTION = /\b(always|success|failure|cancelled)\s*\(/i;

/** The four status functions, as GitHub answers them for a job whose needs ended in `results`. */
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
    status('failure', results.some((r) => r === 'failure')),
    status('cancelled', false),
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

/** The Actions truthiness rule: false, 0, NaN, '' and null are falsy, everything else truthy. */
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

/** The job's `needs` context: its declared needs only, as on GitHub. */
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
 * status function carries GitHub's implicit `success()`.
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
 * The `matrix.path` values the runner starts. A matrix left empty by its excludes still
 * starts ONE job, with an empty `matrix.path` — the defect this file exists for.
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
 * One release run, job by job in `needs` order: `absent`, `skipped`, `runs`, or the matrix
 * paths a matrix job starts. A job that starts is assumed to succeed, so a gate that wrongly
 * admits one shows up as a wrong matrix rather than hiding behind a dependent's skip.
 */
function simulate(jobs: Jobs, release: JobState): string {
  const state: Record<string, JobState> = { release };
  const cells: string[] = [];
  for (const [name, label] of [
    ['upload-release-artifacts', 'upload'],
    ['migrate-d1-staging', 'migrate'],
    ['deploy-staging', 'deploy'],
  ] as const) {
    const job = jobs[name];
    const started = starts(job, state);
    state[name] = { result: started ? 'success' : 'skipped' };
    const cell =
      job === undefined
        ? 'absent'
        : !started
          ? 'skipped'
          : job.strategy?.matrix?.path === undefined
            ? 'runs'
            : JSON.stringify(matrixPaths(job, state));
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

async function renderJobs(set: ComponentSet, mutate: (yaml: string) => string = (y) => y): Promise<Jobs> {
  const rendered = await renderTemplate(TEMPLATE, {
    ...fixtureContext,
    components: set.components,
    databases: set.databases,
  });
  return (parseYaml(mutate(rendered)) as { jobs: Jobs }).jobs;
}

/** What every release subset should do, against what the rendered jobs do. */
function table(set: ComponentSet, jobs: Jobs): { outcomes: string[]; expected: string[] } {
  const hasD1 = set.databases.some((db) => db.type === 'd1');
  const shipsArtifacts =
    set.components.some((c) => c.type !== 'mobile') || !set.components.some((c) => c.type === 'mobile');
  const outcomes: string[] = [];
  const expected: string[] = [];
  for (const released of subsets(set.components)) {
    const label = `[${released.map((c) => c.path).join(', ')}]`;
    outcomes.push(`${label} ${simulate(jobs, releaseOf(released.map((c) => c.path)))}`);
    const shipped = released.filter((c) => c.type !== 'mobile').map((c) => c.path);
    // A product of mobile apps alone (or none) renders no artifact jobs at all.
    const artifacts = !shipsArtifacts ? 'absent' : shipped.length > 0 ? JSON.stringify(shipped) : 'skipped';
    // Migrations run when the release names a worker or a D1 path, by exact path. D1 paths
    // are not release packages, so among these subsets only a worker starts them.
    const migrate = !hasD1 ? 'absent' : released.some((c) => c.type === 'worker') ? 'runs' : 'skipped';
    expected.push(`${label} upload=${artifacts} migrate=${migrate} deploy=${artifacts}`);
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
      { name: 'web', type: 'frontend', path: 'frontend/web' },
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
    ],
    databases: [],
  },
  {
    name: 'one mobile + web',
    components: [
      { name: 'web', type: 'frontend', path: 'frontend/web' },
      { name: 'app', type: 'mobile', path: 'mobile/app' },
    ],
    databases: [],
  },
  {
    name: 'several mobile + api + web, with a D1 database',
    components: [
      { name: 'web', type: 'frontend', path: 'frontend/web' },
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
      { name: 'svc', type: 'go', path: 'server/svc' },
      { name: 'rider', type: 'mobile', path: 'mobile/rider' },
      { name: 'driver', type: 'mobile', path: 'mobile/driver' },
    ],
    databases: [{ type: 'd1', name: 'main', path: 'edge/d1/main', schemas: [] }],
  },
  {
    name: 'mobile only',
    components: [{ name: 'app', type: 'mobile', path: 'mobile/app' }],
    databases: [],
  },
  {
    name: 'mobile only, with a D1 database',
    components: [{ name: 'app', type: 'mobile', path: 'mobile/app' }],
    databases: [{ type: 'd1', name: 'main', path: 'edge/d1/main', schemas: [] }],
  },
  {
    // A released path that merely STARTS WITH a migration path must not start migrations.
    name: 'a component whose path extends a worker path, with a D1 database',
    components: [
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
      { name: 'api-v2', type: 'frontend', path: 'edge/workers/api-v2' },
    ],
    databases: [{ type: 'd1', name: 'main', path: 'edge/d1/main', schemas: [] }],
  },
  {
    name: 'no components yet',
    components: [],
    databases: [],
  },
];

describe.each(SETS)('release.yml for $name', (set) => {
  it('uploads and deploys exactly the non-mobile paths of every release, and migrates only on a worker or D1 path', async () => {
    const { outcomes, expected } = table(set, await renderJobs(set));
    expect(outcomes).toEqual(expected);
  });

  it.each(['failure', 'cancelled'] as const)(
    'skips every downstream job, without an expression error, when `release` ends in %s',
    async (result) => {
      // release-please-action@v5 sets paths_released to '[]' on a push that releases nothing;
      // a failed or cancelled `release` leaves both outputs ''. fromJSON('') throws, so any
      // gate that reached it would fail here rather than skip.
      const jobs = await renderJobs(set);
      const run = simulate(jobs, { result, outputs: { releases_created: '', paths_released: '' } });
      const skipped = ['upload', 'migrate', 'deploy'].map((label) => {
        const name = { upload: 'upload-release-artifacts', migrate: 'migrate-d1-staging', deploy: 'deploy-staging' }[label];
        return `${label}=${jobs[name ?? ''] === undefined ? 'absent' : 'skipped'}`;
      });
      expect(run).toBe(skipped.join(' '));
    },
  );
});

describe('the status-function model', () => {
  it('sees the implicit success(): deploy-staging with always() replaced by true goes red', async () => {
    // Mutant: without always(), deploy-staging inherits the implicit success() and skips
    // whenever migrate-d1-staging skipped — every release that names no worker. A model that
    // evaluated the `if:` bare would not notice.
    const set = SETS.find((s) => s.name.startsWith('several mobile'));
    if (set === undefined) throw new Error('fixture set missing');
    const mutant = await renderJobs(set, (yaml) => yaml.replace('always() &&', 'true &&'));
    expect(mutant['deploy-staging']?.if).not.toMatch(STATUS_FUNCTION);

    const { outcomes, expected } = table(set, mutant);
    expect(outcomes).not.toEqual(expected);
    expect(outcomes).toContain(
      '[frontend/web] upload=["frontend/web"] migrate=skipped deploy=skipped',
    );
    expect(expected).toContain(
      '[frontend/web] upload=["frontend/web"] migrate=skipped deploy=["frontend/web"]',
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
        { name: 'ap', type: 'frontend', path: 'mobile/ap' },
        { name: 'app', type: 'mobile', path: 'mobile/app' },
      ],
      databases: [],
    });
    expect(starts(jobs['upload-release-artifacts'], { release: releaseOf(['mobile/app']) })).toBe(false);
  });
});
