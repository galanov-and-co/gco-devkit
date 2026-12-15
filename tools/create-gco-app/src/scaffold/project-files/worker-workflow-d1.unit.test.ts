/**
 * UNIT — a worker's CI paths, and the D1 migrations each deploy applies, follow the D1 databases the worker binds:
 * one migration per schema, named by the binding the D1 package's own `wrangler.toml` gives that schema.
 *
 * The deploy's `d1` job decides what `worker-deploy.yml` hands the shared workflow, so its step's own `run:` is run
 * under bash here, in a clone of a repository whose release tags differ from the dispatched commit, its env evaluated
 * with `@actions/expressions`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { renderTemplate } from '../../engine/template.js';
import type { Component, TemplateContext } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';
import { TEMPLATES_DIR } from '../templates-dir.js';
import { renderWorkflows } from './workflows.js';
import { addD1SchemaBinding } from './wrangler.js';

const DATABASES: DatabaseResource[] = [
  { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public', 'billing'] },
  { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: ['public'] },
];

function contextFor(components: Component[]): TemplateContext {
  return {
    projectName: 'paths',
    org: 'test-org',
    orgRepo: 'test-org/paths',
    domain: 'paths.example.com',
    components,
    databases: DATABASES,
    hasComponentType: { worker: true },
  };
}

const worker = (name: string, to: string[]): Component => ({
  type: 'worker',
  name,
  path: `edge/workers/${name}`,
  bindings: to.map((db) => ({ kind: 'd1' as const, to: db })),
});

/** Hosts binding no D1 and one, a caller of the first, and workers binding none, one, one of two schemas, and two. */
const WORKERS: Component[] = [
  { ...worker('tenant', []), role: 'durable-object', classes: ['Tenant'] },
  { ...worker('ledger', ['audit']), role: 'durable-object', classes: ['Ledger'] },
  { ...worker('gateway', []), bindings: [{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }] },
  worker('web', []),
  worker('api', ['audit']),
  worker('shop', ['main']),
  worker('both', ['main', 'audit']),
];

const ENVIRONMENTS = ['staging', 'production'] as const;
type Environment = (typeof ENVIRONMENTS)[number];

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'worker-workflow-d1-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface CiOn {
  on: { push: { paths: string[] }; pull_request: { paths: string[] } };
}
interface Step {
  id?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}
interface Job {
  needs?: string;
  if?: string;
  outputs?: Record<string, string>;
  steps?: Step[];
  with?: Record<string, string>;
}
interface DeployWorkflow {
  on: { workflow_dispatch: { inputs: Record<string, { type?: string; default?: string; options?: string[] }> } };
  jobs: Record<string, Job | undefined>;
}

async function read<T>(name: string): Promise<T> {
  return parseYaml(await readFile(path.join(root, '.github', 'workflows', name), 'utf-8')) as T;
}

/** Each schema's binding and migrations directory under `environment`, as the scaffolder writes the D1 package `db`. */
async function schemaBindings(db: DatabaseResource, environment: Environment) {
  const file = path.join(root, `${db.name}.toml`);
  await writeFile(
    file,
    await renderTemplate(path.join(TEMPLATES_DIR, 'databases', 'd1', 'wrangler.toml.eta'), {
      ...contextFor([]),
      dbName: db.name,
    }),
  );
  for (const schema of db.schemas.slice(1)) await addD1SchemaBinding(file, schema, db.name);
  const config = parseToml(await readFile(file, 'utf-8')) as unknown as {
    env: Record<Environment, { d1_databases: { binding: string; migrations_dir: string }[] }>;
  };
  return config.env[environment].d1_databases;
}

interface Dispatch {
  version: string;
  'service-path': string;
  environment: Environment;
  'migrations-path'?: string;
  'database-name'?: string;
}

/** A value with each `${{ inputs.… }}` in it evaluated against the dispatch; an input not given is ''. */
function withInputs(value: string, dispatch: Dispatch): string {
  const inputs: Record<string, string> = { 'migrations-path': '', 'database-name': '', ...dispatch };
  const context = new data.Dictionary({
    key: 'inputs',
    value: JSON.parse(JSON.stringify(inputs), data.reviver) as data.ExpressionData,
  });
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, source: string) =>
    new Evaluator(new Parser(new Lexer(source).lex().tokens, ['inputs'], []).parse(), context).evaluate().coerceString(),
  );
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });

/**
 * Commit `spec` as `.gco.spec.json` (none when undefined), with the release config naming every worker and a
 * `wrangler.toml` for each, which binds a D1 where `binds` says so, and tag it.
 */
async function commit(
  origin: string,
  spec: object | undefined,
  tags: string[],
  binds: (w: Component) => boolean,
): Promise<void> {
  for (const w of WORKERS) {
    await mkdir(path.join(origin, w.path), { recursive: true });
    await writeFile(path.join(origin, w.path, 'wrangler.toml'), `name = "w"\n${binds(w) ? '' : '# '}[[env.staging.d1_databases]]\n`);
  }
  await mkdir(path.join(origin, '.github'), { recursive: true });
  const packages = Object.fromEntries(WORKERS.map((w) => [w.path, { component: `worker-${w.name}` }]));
  await writeFile(path.join(origin, '.github', 'release-please-config.json'), JSON.stringify({ packages }));
  await rm(path.join(origin, '.gco.spec.json'), { force: true });
  if (spec !== undefined) await writeFile(path.join(origin, '.gco.spec.json'), JSON.stringify(spec));
  git(origin, 'add', '.');
  git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'state');
  for (const tag of tags) git(origin, 'tag', tag);
}

/** Every worker's tag at `version`. */
const tagsAt = (version: string) => WORKERS.map((w) => `worker-${w.name}-v${version}`);

/**
 * Run the `d1` job's step for a dispatch, in a shallow clone of the dispatched commit as `actions/checkout` makes it:
 * its exit code, what it printed, and the outputs it wrote.
 */
async function resolveD1(origin: string, workflow: DeployWorkflow, dispatch: Dispatch) {
  const step = workflow.jobs['d1']?.steps?.find((s) => s.id === 'd1');
  if (step?.run === undefined) throw new Error('worker-deploy.yml has no d1 step');
  const output = path.join(root, 'output');
  await writeFile(output, '');
  const clone = await mkdtemp(path.join(root, 'clone-'));
  git(root, 'clone', '--quiet', '--depth', '1', '--no-tags', `file://${origin}`, clone);
  const env = Object.entries(step.env ?? {}).map(([key, value]) => [key, withInputs(value, dispatch)]);
  const ran = spawnSync('bash', ['-c', step.run], {
    cwd: clone,
    encoding: 'utf-8',
    env: { PATH: process.env['PATH'], GITHUB_OUTPUT: output, ...(Object.fromEntries(env) as Record<string, string>) },
  });
  const lines = (await readFile(output, 'utf-8')).split('\n').filter((line) => line !== '');
  return {
    status: ran.status,
    stdout: ran.stdout,
    outputs: Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])),
  };
}

describe('worker workflows and bound D1 databases', () => {
  it("lists each bound D1's path in the worker's CI paths, and no other database's", async () => {
    await renderWorkflows(root, contextFor([worker('api', ['audit']), worker('web', [])]));

    const api = await read<CiOn>('worker-api-ci.yml');
    const unbound = await read<CiOn>('worker-web-ci.yml');
    for (const paths of [api.on.push.paths, api.on.pull_request.paths]) {
      expect(paths).toContain('edge/d1/audit/**');
      expect(paths.filter((p) => p.startsWith('edge/d1'))).toEqual(['edge/d1/audit/**']);
    }
    expect(unbound.on.push.paths.filter((p) => p.startsWith('edge/d1'))).toEqual([]);
  });

  it("migrates each schema of a D1 on a release through the binding its wrangler.toml gives it on staging", async () => {
    await renderWorkflows(root, contextFor(WORKERS));

    const release = await read<{ jobs: Record<string, Job | undefined> }>('release.yml');
    const migrations = (release.jobs['migrate-d1-staging']?.steps ?? []).filter((s) =>
      s.uses?.includes('/apply-d1-migrations@'),
    );
    const expected = [];
    for (const db of DATABASES) {
      for (const { binding } of await schemaBindings(db, 'staging')) expected.push([db.path, 'staging', binding]);
    }
    expect(expected).toHaveLength(3);
    expect(migrations.map((s) => [s.with?.['migrations-path'], s.with?.['environment'], s.with?.['database-name']])).toEqual(
      expected,
    );
  });
});

describe('the D1 a worker-deploy.yml dispatch migrates', () => {
  let deploy: DeployWorkflow;
  let origin: string;

  beforeEach(async () => {
    await renderWorkflows(root, contextFor(WORKERS));
    deploy = await read<DeployWorkflow>('worker-deploy.yml');
  });

  afterAll(async () => {
    await rm(origin, { recursive: true, force: true });
  });

  beforeAll(async () => {
    origin = await mkdtemp(path.join(tmpdir(), 'worker-workflow-d1-origin-'));
    git(origin, 'init', '--quiet');
    // x.x.0 and x.x.1 of the first four differ only in `wrangler.toml`, which binds a D1 at x.x.0 and none at x.x.1:
    // 0.9 predates the spec, at 0.8 the spec lacks the workers, 0.7 is a project with no D1 in the spec, and at 1.1
    // the spec gives no worker a D1. 1.0 is from a spec that recorded a worker's D1s under `databases`; 2.0.0 is
    // today's bindings; the dispatched commit binds `main` to every worker, unreleased.
    const unbound = WORKERS.map((w) => worker(w.name, []));
    for (const [patch, binds] of [[0, () => true], [1, () => false]] as const) {
      await commit(origin, undefined, tagsAt(`0.9.${patch}`), binds);
      await commit(origin, { components: [], databases: DATABASES }, tagsAt(`0.8.${patch}`), binds);
      await commit(origin, { components: [], databases: [] }, tagsAt(`0.7.${patch}`), binds);
      await commit(origin, { components: unbound, databases: DATABASES }, tagsAt(`1.1.${patch}`), binds);
    }
    for (const [patch, databases] of [['audit'], [], ['main', 'audit'], ['main']].entries()) {
      const legacy = WORKERS.map((w) => ({ type: w.type, name: w.name, path: w.path, databases }));
      await commit(origin, { components: legacy, databases: DATABASES }, tagsAt(`1.0.${patch}`), () => databases.length > 0);
    }
    await commit(origin, { components: WORKERS, databases: DATABASES }, tagsAt('2.0.0'), (w) =>
      (w.bindings ?? []).some((b) => b.kind === 'd1'),
    );
    const ahead = WORKERS.map((w) => worker(w.name, ['main']));
    await commit(origin, { components: ahead, databases: DATABASES }, [], () => true);
  });

  it("offers the project's worker paths and no D1 default", () => {
    const inputs = deploy.on.workflow_dispatch.inputs;
    expect(inputs['service-path']).toMatchObject({ type: 'choice', options: WORKERS.map((w) => w.path) });
    expect(inputs['migrations-path']).not.toHaveProperty('default');
    expect(inputs['database-name']).not.toHaveProperty('default');
  });

  it("hands the shared workflow the d1 job's outputs, and deploys nothing when that job fails", () => {
    expect(deploy.jobs['deploy']).toMatchObject({
      needs: 'd1',
      with: {
        'd1-migrations': '${{ needs.d1.outputs.d1-migrations }}',
      },
    });
    // The shared workflow refuses the list given with its one-D1 pair.
    expect(deploy.jobs['deploy']?.with).not.toHaveProperty('migrations-path');
    expect(deploy.jobs['deploy']?.with).not.toHaveProperty('database-name');
    // No `if:` means `success()`: a failed `d1` job skips the deploy.
    expect(deploy.jobs['deploy']).not.toHaveProperty('if');
    expect(deploy.jobs['d1']?.outputs).toEqual({
      'd1-migrations': '${{ steps.d1.outputs.d1-migrations }}',
    });
    expect(deploy.jobs['d1']?.steps?.map((s) => s.id ?? s.uses)).toEqual(['actions/checkout@v7', 'd1']);
  });

  describe.each(ENVIRONMENTS)('on %s', (environment) => {
    const dispatch = (name: string, version: string, given: Partial<Dispatch> = {}) =>
      resolveD1(origin, deploy, { 'service-path': `edge/workers/${name}`, environment, version, ...given });
    const migrates = (...list: [dir: string, name: string | undefined][]) => ({
      status: 0,
      outputs: {
        'd1-migrations': list.length === 0 ? '' : JSON.stringify(list.map(([dir, name]) => ({ 'migrations-path': dir, 'database-name': name }))),
      },
    });
    const none = migrates();
    const given = migrates(['edge/d1/audit', 'renamed-db']);
    const pair = { 'migrations-path': 'edge/d1/audit', 'database-name': 'renamed-db' };

    it('migrates nothing for a worker that binds no D1', async () => {
      for (const name of ['tenant', 'gateway', 'web']) expect(await dispatch(name, '2.0.0')).toMatchObject(none);
    });

    it('migrates the one D1 a worker or a host binds, through its binding', async () => {
      const [bound] = await schemaBindings(DATABASES[1]!, environment);
      for (const name of ['api', 'ledger']) {
        expect(await dispatch(name, '2.0.0')).toMatchObject(migrates(['edge/d1/audit', bound?.binding]));
      }
    });

    it('reads what the worker binds at the release tag, not at the dispatched commit', async () => {
      expect(await dispatch('api', '1.1.1')).toMatchObject(none);
    });

    it.each([
      ['a D1 of two schemas', 'shop', ['main']],
      ['two D1s', 'both', ['main', 'audit']],
    ])('migrates every schema of a worker that binds %s, and refuses a pair, which names one', async (_, name, dbs) => {
      const all: [string, string][] = [];
      for (const db of DATABASES.filter((d) => dbs.includes(d.name))) {
        for (const { binding } of await schemaBindings(db, environment)) all.push([db.path, binding]);
      }
      expect(await dispatch(name, '2.0.0')).toMatchObject(migrates(...all));
      for (const one of [pair, { ...pair, 'migrations-path': 'edge/d1/main' }]) {
        const ran = await dispatch(name, '2.0.0', one);
        expect(ran).toMatchObject({ status: 1, outputs: {} });
        expect(ran.stdout).toMatch(/^::error::.*leave both blank/m);
        for (const [dir, binding] of all) expect(ran.stdout).toContain(`${dir} ${binding}`);
      }
    });

    it('takes a given pair for the D1 the worker binds, whatever its name', async () => {
      expect(await dispatch('api', '2.0.0', pair)).toMatchObject(given);
    });

    it('refuses a given pair for a D1 the worker does not bind', async () => {
      const other = { ...pair, 'migrations-path': 'edge/d1/main' };
      for (const [name, wrong] of [['api', other], ['web', pair]] as const) {
        const ran = await dispatch(name, '2.0.0', wrong);
        expect(ran).toMatchObject({ status: 1, outputs: {} });
        expect(ran.stdout).toContain('::error::');
      }
    });

    it('refuses half a pair', async () => {
      for (const name of ['web', 'api', 'both']) {
        for (const half of [{ 'migrations-path': 'edge/d1/audit' }, { 'database-name': 'renamed-db' }]) {
          const ran = await dispatch(name, '2.0.0', half);
          expect(ran).toMatchObject({ status: 1, outputs: {} });
          expect(ran.stdout).toContain('::error::');
        }
      }
    });

    it.each([
      ['0.9.0', 'has no spec'],
      ['0.8.0', 'does not list the worker'],
      ['0.7.0', 'lists no D1 in the project'],
      ['1.1.0', 'gives the worker no D1'],
    ])('asks for the pair at %s, which %s, when wrangler.toml binds a D1', async (version) => {
      const blank = await dispatch('api', version);
      expect(blank).toMatchObject({ status: 1, outputs: {} });
      expect(blank.stdout).toContain('::error::');
      expect(await dispatch('api', version, pair)).toMatchObject(given);
    });

    it.each([
      ['0.9.1', 'has no spec, and wrangler.toml binds no D1'],
      ['0.8.1', 'does not list the worker, and wrangler.toml binds no D1'],
      ['0.7.1', 'lists no D1 in the project'],
      ['1.0.1', "has an empty `databases`"],
    ])('migrates nothing at %s, which %s', async (version) => {
      expect(await dispatch('api', version)).toMatchObject(none);
    });

    it("reads a worker's old `databases` as the D1s it binds", async () => {
      expect(await dispatch('api', '1.0.0')).toMatchObject(migrates(['edge/d1/audit', 'DB_PUBLIC']));
      const other = { 'migrations-path': 'edge/d1/main', 'database-name': 'DB_PUBLIC' };
      expect(await dispatch('api', '1.0.0', other)).toMatchObject({ status: 1, outputs: {} });
      const main: [string, string][] = [['edge/d1/main', 'DB_PUBLIC'], ['edge/d1/main', 'DB_BILLING']];
      for (const [version, all] of [
        ['1.0.2', [...main, ['edge/d1/audit', 'DB_PUBLIC']]],
        ['1.0.3', main],
      ] as [string, [string, string][]][]) {
        expect(await dispatch('api', version)).toMatchObject(migrates(...all));
        expect(await dispatch('api', version, other)).toMatchObject({ status: 1, outputs: {} });
      }
    });

    it('refuses a version that has no release tag', async () => {
      const ran = await dispatch('api', '9.9.9');
      expect(ran).toMatchObject({ status: 1, outputs: {} });
      expect(ran.stdout).toContain('worker-api-v9.9.9');
    });
  });
});
