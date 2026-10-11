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
 * the runner does, empty-after-exclude included. Only `always()`, a status function the
 * evaluator leaves to its host, is supplied here.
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

const ALWAYS = {
  name: 'always',
  minArgs: 0,
  maxArgs: 0,
  call: (): data.ExpressionData => new data.BooleanData(true),
};

type Needs = Record<string, unknown>;

/** Evaluates one expression, with or without its `${{ }}` delimiters, against `needs`. */
function evaluate(source: string, needs: Needs): data.ExpressionData {
  const bare = source.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const parsed = new Parser(new Lexer(bare).lex().tokens, ['needs'], [ALWAYS]).parse();
  const context = new data.Dictionary({
    key: 'needs',
    value: JSON.parse(JSON.stringify(needs), data.reviver) as data.ExpressionData,
  });
  return new Evaluator(parsed, context, new Map([['always', ALWAYS]])).evaluate();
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

interface Job {
  if?: string | boolean;
  strategy?: { matrix?: { path?: string; exclude?: { path?: string }[] } };
}

/** Whether the job starts. A job the template did not emit never does. */
function runs(job: Job | undefined, needs: Needs): job is Job {
  if (job === undefined) return false;
  if (job.if === undefined) return true;
  if (typeof job.if === 'boolean') return job.if;
  return truthy(evaluate(job.if, needs));
}

/**
 * The `matrix.path` values the runner starts. A matrix left empty by its excludes still
 * starts ONE job, with an empty `matrix.path` — the defect this file exists for.
 */
function matrixPaths(job: Job, needs: Needs): string[] {
  const source = job.strategy?.matrix?.path;
  if (source === undefined) throw new Error('job has no matrix.path');
  const expanded = evaluate(source, needs);
  if (expanded.kind !== data.Kind.Array) throw new Error(`matrix.path is not an array: ${source}`);
  const excluded = new Set((job.strategy?.matrix?.exclude ?? []).map((e) => e.path));
  const paths = expanded
    .values()
    .map((v) => v.coerceString())
    .filter((p) => !excluded.has(p));
  return paths.length === 0 ? [''] : paths;
}

/** Every subset of `items`, the empty one included. */
function subsets<T>(items: readonly T[]): T[][] {
  return items.reduce<T[][]>((acc, item) => [...acc, ...acc.map((s) => [...s, item])], [[]]);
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

describe.each(SETS)('release.yml for $name', ({ components, databases }) => {
  it('uploads and deploys exactly the non-mobile paths of every release, and migrates only on a worker or D1 path', async () => {
    const rendered = await renderTemplate(TEMPLATE, { ...fixtureContext, components, databases });
    const jobs = (parseYaml(rendered) as { jobs: Record<string, Job> }).jobs;
    const upload = jobs['upload-release-artifacts'];
    const migrate = jobs['migrate-d1-staging'];
    const deploy = jobs['deploy-staging'];

    const outcomes: string[] = [];
    const expected: string[] = [];
    for (const released of subsets(components)) {
      const paths = released.map((c) => c.path);
      const shipped = released.filter((c) => c.type !== 'mobile').map((c) => c.path);
      const release = {
        result: 'success',
        outputs: {
          releases_created: paths.length > 0 ? 'true' : 'false',
          paths_released: JSON.stringify(paths),
        },
      };

      // A job that runs is assumed to succeed, so a gate that wrongly admits one shows up
      // as a wrong matrix rather than hiding behind a dependent's skip.
      const uploadRuns = runs(upload, { release });
      const migrateRuns = runs(migrate, { release });
      const needs = {
        release,
        'upload-release-artifacts': { result: uploadRuns ? 'success' : 'skipped' },
        'migrate-d1-staging': { result: migrateRuns ? 'success' : 'skipped' },
      };

      const uploadCell = runs(upload, { release })
        ? JSON.stringify(matrixPaths(upload, { release }))
        : 'skipped';
      const deployCell = runs(deploy, needs) ? JSON.stringify(matrixPaths(deploy, needs)) : 'skipped';
      const label = `[${paths.join(', ')}]`;
      const migrateCell = migrate === undefined ? 'absent' : migrateRuns ? 'runs' : 'skipped';
      outcomes.push(`${label} upload=${uploadCell} deploy=${deployCell} migrate=${migrateCell}`);
      const want = shipped.length > 0 ? JSON.stringify(shipped) : 'skipped';
      // Migrations run when the release names a worker or a D1 path, by exact path. D1
      // paths are not release packages, so among these subsets only a worker starts them.
      const wantMigrate =
        databases.every((db) => db.type !== 'd1')
          ? 'absent'
          : released.some((c) => c.type === 'worker')
            ? 'runs'
            : 'skipped';
      expected.push(`${label} upload=${want} deploy=${want} migrate=${wantMigrate}`);
    }

    expect(outcomes).toEqual(expected);
  });
});

describe('release.yml upload gate', () => {
  it('stays the bare releases_created gate when the product has no mobile component', async () => {
    const rendered = await renderTemplate(TEMPLATE, {
      ...fixtureContext,
      components: SETS[0]?.components ?? [],
      databases: [],
    });
    const jobs = (parseYaml(rendered) as { jobs: Record<string, Job> }).jobs;
    expect(jobs['upload-release-artifacts']?.if).toBe(
      "needs.release.outputs.releases_created == 'true'",
    );
  });

  it('names each non-mobile path by exact array membership, never a substring of the JSON text', async () => {
    // `contains()` on the raw `paths_released` string is a substring test: a release of
    // `mobile/app` alone would match a component at `mobile/ap`. Membership in the parsed
    // array cannot.
    const rendered = await renderTemplate(TEMPLATE, {
      ...fixtureContext,
      components: [
        { name: 'ap', type: 'frontend', path: 'mobile/ap' },
        { name: 'app', type: 'mobile', path: 'mobile/app' },
      ],
      databases: [],
    });
    const upload = (parseYaml(rendered) as { jobs: Record<string, Job> }).jobs[
      'upload-release-artifacts'
    ];
    if (upload === undefined) throw new Error('release.yml lost upload-release-artifacts');
    const release = {
      outputs: { releases_created: 'true', paths_released: JSON.stringify(['mobile/app']) },
    };
    expect(runs(upload, { release })).toBe(false);
  });
});
