/**
 * structure — a host of Durable Object classes.
 *
 * A worker whose spec entry records `"role": "durable-object"` is a host: its entry re-exports
 * `src/classes.generated.ts` and keeps an empty default export, each class in its "classes" has its own module, a
 * re-export and an `[exports.<Class>]` table in the wrangler region, inherited by every environment, and the host
 * carries no HTTP app and no route. Render-only, on the create and add entry points. Each row fails when no scenario
 * holds a host, so a matrix that loses its hosts cannot pass them vacuously. A host with the i18n part holds its
 * renderer and the shared sync step and assets entries; one without holds no piece of the part. A host has no OpenAPI
 * or bundle-size script, its CI caller turns both steps off, and OpenAPI's component graph never lists it. Each class
 * extends the class shell and has its Drizzle config and migrations directory; the host's modules import schemas as
 * `#schema/<module>`, which its lint config lists in `schemaPaths`.
 *
 * In the dev stack a host's compose service has no Traefik route and a TCP healthcheck on its port, and the staging
 * deploy runs the hosts before any caller of a host. A caller, bound with `add binding` on a scaffold of its own to each
 * host its scenario does not bind already, runs each bound host in its container (one `-c` per host's config, a watch
 * on each host's `src`), its CI paths cover each host, and the staging split names it a caller.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBinding } from '../../src/add.js';
import { classModuleFile, classModuleStem, hostClassName } from '../../src/manifest/classes.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK } from '../../src/generated/marks.js';
import { cleanupDir, generateViaAdd, generateViaCreate, SCENARIOS, type GeneratedScaffold } from '../harness/index.js';

interface SpecComponent {
  type: string;
  name: string;
  path: string;
  role?: string;
  classes?: string[];
  i18n?: boolean;
}

interface ObservabilityLogs {
  invocation_logs?: boolean;
}

interface EnvTable {
  assets?: { directory?: string; binding?: string };
  vars?: Record<string, unknown>;
  routes?: unknown;
  route?: unknown;
  workers_dev?: boolean;
  preview_urls?: boolean;
  observability?: { enabled?: boolean; logs?: ObservabilityLogs };
}

interface WranglerConfig extends EnvTable {
  main?: string;
  exports?: Record<string, { type?: string; storage?: string }>;
  env?: Record<string, EnvTable>;
}

/** The HTTP app's own files, which the `http/` overlay renders and a host never holds. */
const HTTP_ONLY = ['src/greeting', 'src/middleware', 'src/errors.ts', 'src/i18n-message.ts', 'tests/greeting'];

/** The i18n part's own files in a host, which an HTTP worker's part (`i18n/http/`) never ships. */
const HOST_I18N_FILES = ['src/i18n/render.ts', 'tests/i18n/render.unit.test.ts'];

/** The HTTP worker's i18n part's files, which a host never holds. */
const HTTP_I18N_FILES = ['src/i18n/request.ts', 'src/i18n/negotiate.ts', 'tests/i18n/localized-errors.integration.test.ts'];

/** Scenarios holding a host, by their scenario components. */
const HOST_SCENARIOS = SCENARIOS.filter((s) => s.components.some((c) => c.role === 'durable-object'));

async function hostsOf(scaffold: GeneratedScaffold): Promise<SpecComponent[]> {
  const spec = JSON.parse(await readFile(path.join(scaffold.projectDir, '.gco.spec.json'), 'utf-8')) as {
    components: SpecComponent[];
  };
  return spec.components.filter((c) => c.type === 'worker' && c.role === 'durable-object');
}

describe('structure — a host of Durable Object classes [structure]', () => {
  const scaffolds: GeneratedScaffold[] = [];

  beforeAll(async () => {
    for (const scenario of HOST_SCENARIOS) {
      scaffolds.push(await generateViaCreate(scenario, { generateLockfile: false }));
      scaffolds.push(await generateViaAdd(scenario, { generateLockfile: false }));
    }
  }, 600_000);

  afterAll(async () => {
    for (const scaffold of scaffolds) await cleanupDir(scaffold.scenarioDir);
  });

  /** Each host of every scaffold, with a label; fails when there is none. */
  async function eachHost(): Promise<{ scaffold: GeneratedScaffold; host: SpecComponent; dir: string; label: string }[]> {
    const hosts = [];
    for (const scaffold of scaffolds) {
      for (const host of await hostsOf(scaffold)) {
        hosts.push({
          scaffold,
          host,
          dir: path.join(scaffold.projectDir, host.path),
          label: `${scaffold.scenario.slug} (${scaffold.mode}) ${host.path}`,
        });
      }
    }
    // Denominator: every row is vacuous when no scenario holds a host, on either entry point.
    expect(HOST_SCENARIOS.length, 'a scenario holding a host').toBeGreaterThan(0);
    expect(hosts.length).toBeGreaterThanOrEqual(HOST_SCENARIOS.length * 2);
    return hosts;
  }

  it('records each scenario host with the class named after it', async () => {
    for (const { scaffold, host, label } of await eachHost()) {
      const wanted = scaffold.scenario.components.find((c) => c.name === host.name);
      expect(wanted?.role, `${label}: the scenario's role`).toBe('durable-object');
      expect(host.classes, `${label}: "classes"`).toHaveLength(1);
      expect(classModuleStem(host.classes![0]!), `${label}: the class takes the host's name`).toBe(host.name);
    }
  });

  it('exports each class through the plain entry, its classes module and its own module', async () => {
    for (const { host, dir, label } of await eachHost()) {
      const entry = await readFile(path.join(dir, 'src/index.ts'), 'utf-8');
      expect(entry, `${label}: the entry re-exports the classes`).toContain("export * from '#/classes.generated.js';");
      expect(entry, `${label}: the empty default export`).toContain('export default {} satisfies ExportedHandler<Env>;');
      const classesModule = await readFile(path.join(dir, 'src/classes.generated.ts'), 'utf-8');
      const generated = await readFile(path.join(dir, 'src/worker.generated.ts'), 'utf-8');
      for (const cls of host.classes ?? []) {
        expect(classesModule, `${label}: re-exports ${cls}`).toContain(
          `export { ${cls} } from '#/${classModuleStem(cls)}.js';`,
        );
        expect(await readFile(path.join(dir, classModuleFile(cls)), 'utf-8'), `${label}: ${cls}'s module`).toContain(
          `export class ${cls} extends ObjectShell<'welcome', ${cls}> {`,
        );
      }
      // import-x/order sorts the shell test's two `@/` imports by path, whichever side of `object-shell` the stem sorts.
      const shellTest = await readFile(path.join(dir, 'tests/object-shell.unit.test.ts'), 'utf-8');
      const classAt = shellTest.indexOf(`from '@/${classModuleStem(host.classes![0]!)}';`);
      expect(classAt, `${label}: the shell test imports the class`).toBeGreaterThan(-1);
      expect(classAt < shellTest.indexOf("from '@/object-shell';"), `${label}: the shell test's import order`).toBe(
        classModuleStem(host.classes![0]!) < 'object-shell',
      );
      expect(generated, `${label}: the generated class list`).toContain(
        `export const classes = [${(host.classes ?? []).map((c) => `'${c}'`).join(', ')}] as const;`,
      );
    }
  });

  it('gives each class the shell, its Drizzle config and migrations, and the host its schema imports and scripts', async () => {
    for (const { host, dir, label } of await eachHost()) {
      expect(existsSync(path.join(dir, 'src/object-shell.ts')), `${label}: the class shell`).toBe(true);
      for (const cls of host.classes ?? []) {
        const config = await readFile(path.join(dir, `drizzle/${cls}.config.ts`), 'utf-8');
        expect(config, `${label}: ${cls}'s migrations directory`).toContain(`out: './drizzle/${cls}'`);
        expect(config, `${label}: ${cls}'s WITHOUT ROWID list`).toContain('export const withoutRowid');
        const journal = JSON.parse(await readFile(path.join(dir, `drizzle/${cls}/meta/_journal.json`), 'utf-8')) as {
          entries: unknown[];
        };
        expect(journal.entries.length, `${label}: ${cls}'s example migrations`).toBe(2);
        expect(existsSync(path.join(dir, `drizzle/${cls}/migrations.js`)), `${label}: ${cls}'s migrations.js`).toBe(true);
      }
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as {
        scripts?: Record<string, string>;
        imports?: Record<string, string>;
      };
      expect(pkg.imports?.['#schema/*'], `${label}: the schema import path`).toBe('./src/*/schema.ts');
      expect(pkg.scripts?.['db:generate'], `${label}: db:generate`).toBe('node ./scripts/db-generate.mjs');
      expect(pkg.scripts?.['db:check-base'], `${label}: db:check-base`).toBe(
        'node ./scripts/check-migrations-base.mjs && node ./scripts/check-classes-base.mjs',
      );
      const eslint = await readFile(path.join(dir, 'eslint.config.js'), 'utf-8');
      expect(eslint, `${label}: the host's schemas in schemaPaths`).toMatch(/schemaPaths = \[\s*'#schema'/);
    }
  });

  it('declares each class as an [exports.<Class>] table in the region, inherited by every environment', async () => {
    for (const { host, dir, label } of await eachHost()) {
      const text = await readFile(path.join(dir, 'wrangler.toml'), 'utf-8');
      const config = parseToml(text) as WranglerConfig;
      expect(Object.keys(config.exports ?? {}), `${label}: the exports tables`).toEqual(host.classes);
      for (const cls of host.classes ?? []) {
        expect(config.exports?.[cls], `${label}: [exports.${cls}]`).toEqual({ type: 'durable-object', storage: 'sqlite' });
        const at = text.indexOf(`[exports.${cls}]`);
        expect(at > text.indexOf(BINDINGS_BEGIN_MARK) && at < text.indexOf(BINDINGS_END_MARK), `${label}: in the region`).toBe(
          true,
        );
      }
      for (const env of ['staging', 'production']) {
        expect(config.env?.[env], `${label}: [env.${env}]`).toBeDefined();
        expect((config.env?.[env] as Record<string, unknown>)['exports'], `${label}: ${env} inherits exports`).toBeUndefined();
      }
    }
  });

  it('carries no route, keeps workers.dev and preview URLs off and its invocation logs off', async () => {
    for (const { dir, label } of await eachHost()) {
      const config = parseToml(await readFile(path.join(dir, 'wrangler.toml'), 'utf-8')) as WranglerConfig;
      const tables: [string, EnvTable | undefined][] = [
        ['top level', config],
        ['env.staging', config.env?.['staging']],
        ['env.production', config.env?.['production']],
      ];
      for (const [where, table] of tables) {
        expect(table?.routes, `${label}: no routes at ${where}`).toBeUndefined();
        expect(table?.route, `${label}: no route at ${where}`).toBeUndefined();
        expect(table?.observability?.enabled, `${label}: observability at ${where}`).toBe(true);
        expect(table?.observability?.logs?.invocation_logs, `${label}: invocation logs at ${where}`).toBe(false);
      }
      for (const env of ['staging', 'production']) {
        expect(config.env?.[env]?.workers_dev, `${label}: workers_dev in ${env}`).toBe(false);
        expect(config.env?.[env]?.preview_urls, `${label}: preview_urls in ${env}`).toBe(false);
      }
    }
  });

  it('holds no HTTP app file', async () => {
    for (const { dir, label } of await eachHost()) {
      expect(HTTP_ONLY.filter((rel) => existsSync(path.join(dir, rel))), `${label}: HTTP-only files`).toEqual([]);
    }
  });

  it('gives a host no OpenAPI or bundle-size script, and a CI caller that turns both steps off', async () => {
    for (const { scaffold, host, dir, label } of await eachHost()) {
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as {
        scripts: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const scripts = Object.keys(pkg.scripts);
      // The HTTP parts are gated by role: no Hono and no OpenAPI tooling; zod stays for the env schema.
      expect(
        [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})].filter((name) =>
          /hono|openapi|orval/.test(name),
        ),
        `${label}: Hono and OpenAPI dependencies`,
      ).toEqual([]);
      expect(pkg.dependencies?.['zod'], `${label}: zod`).toBe('catalog:');
      expect(
        scripts.filter((name) => name.startsWith('openapi:') || name === 'bundle-size:check'),
        `${label}: OpenAPI and bundle-size scripts`,
      ).toEqual([]);
      expect(pkg.scripts['quality:local'], `${label}: quality:local`).not.toMatch(/openapi|bundle-size/);
      const caller = parseYaml(
        await readFile(path.join(scaffold.projectDir, '.github/workflows', `worker-${host.name}-ci.yml`), 'utf-8'),
      ) as { jobs: { ci: { with: Record<string, unknown> } } };
      expect(caller.jobs.ci.with, `${label}: the CI caller's inputs`).toMatchObject({
        'has-openapi': false,
        'has-bundle-size': false,
        'has-object-migrations': true,
      });
      const config = parseYaml(
        await readFile(path.join(scaffold.projectDir, 'packages/openapi/config.yaml'), 'utf-8').catch(() => '{}'),
      ) as { components?: { name: string }[] } | null;
      expect((config?.components ?? []).map((c) => c.name), `${label}: OpenAPI's component graph`).not.toContain(
        `worker-${host.name}`,
      );
    }
  });

  /** Each host of every scaffold, split by whether it records "i18n": true; fails when either side is empty. */
  async function hostsByI18n() {
    const hosts = await eachHost();
    const localized = hosts.filter(({ host }) => host.i18n === true);
    const plain = hosts.filter(({ host }) => host.i18n !== true);
    // Denominator: each scenario host on both entry points, split as the scenarios give it; a matrix that loses its
    // localized host, or its plain one, cannot pass either row vacuously.
    const scenarioHosts = HOST_SCENARIOS.flatMap((s) => s.components.filter((c) => c.role === 'durable-object'));
    const localizedInScenarios = scenarioHosts.filter((c) => c.localized === true).length;
    expect(localizedInScenarios, 'a scenario host with the i18n part').toBeGreaterThan(0);
    expect(scenarioHosts.length - localizedInScenarios, 'a scenario host without the i18n part').toBeGreaterThan(0);
    expect(localized.length, 'a host with the i18n part').toBe(localizedInScenarios * 2);
    expect(plain.length, 'a host without the i18n part').toBe((scenarioHosts.length - localizedInScenarios) * 2);
    for (const { scaffold, host, label } of hosts) {
      const wanted = scaffold.scenario.components.find((c) => c.name === host.name);
      expect(host.i18n === true, `${label}: "i18n" as the scenario gives it`).toBe(wanted?.localized === true);
    }
    return { localized, plain };
  }

  it('gives a host with the i18n part its renderer, the shared sync step and its assets entries, and no HTTP piece', async () => {
    for (const { dir, label } of (await hostsByI18n()).localized) {
      expect(HOST_I18N_FILES.filter((rel) => !existsSync(path.join(dir, rel))), `${label}: the host's part`).toEqual([]);
      expect(HTTP_I18N_FILES.filter((rel) => existsSync(path.join(dir, rel))), `${label}: the HTTP part`).toEqual([]);
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as {
        scripts?: Record<string, string>;
      };
      expect(pkg.scripts?.['i18n:sync'], `${label}: the sync step`).toBeDefined();
      const config = parseToml(await readFile(path.join(dir, 'wrangler.toml'), 'utf-8')) as WranglerConfig;
      expect(config.assets?.binding, `${label}: top-level ASSETS`).toBe('ASSETS');
      expect(config.vars?.['I18N_MODE'], `${label}: top-level I18N_MODE`).toBe('development');
      for (const env of ['staging', 'production']) {
        expect(config.env?.[env]?.assets, `${label}: ${env} assets`).toEqual({ directory: './dist/assets', binding: 'ASSETS' });
        expect(config.env?.[env]?.vars?.['I18N_MODE'], `${label}: ${env} I18N_MODE`).toBe(env);
      }
    }
  });

  it('gives a host without the i18n part no piece of it', async () => {
    for (const { dir, label } of (await hostsByI18n()).plain) {
      expect(existsSync(path.join(dir, 'src/i18n')), `${label}: src/i18n`).toBe(false);
      expect(existsSync(path.join(dir, 'tests/i18n')), `${label}: tests/i18n`).toBe(false);
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as {
        scripts?: Record<string, string>;
      };
      expect(pkg.scripts?.['i18n:sync'], `${label}: the sync step`).toBeUndefined();
      const config = parseToml(await readFile(path.join(dir, 'wrangler.toml'), 'utf-8')) as WranglerConfig;
      expect(config.assets, `${label}: top-level assets`).toBeUndefined();
      expect(config.vars?.['I18N_MODE'], `${label}: I18N_MODE`).toBeUndefined();
    }
  });

  it('gives each host a compose service with no Traefik route and a TCP healthcheck on its port', async () => {
    for (const { scaffold, host, label } of await eachHost()) {
      const service = (await composeOf(scaffold)).services[`worker-${host.name}`];
      expect(service, `${label}: the compose service`).toBeDefined();
      expect(service!.labels, `${label}: Traefik labels`).toBeUndefined();
      expect(service!.command, `${label}: a command of its own`).toBeUndefined();
      const probe = service!.healthcheck?.test ?? [];
      expect(probe.join(' '), `${label}: the TCP probe on 8787`).toContain("require('node:net').connect(8787, '127.0.0.1')");
      expect(probe.join(' '), `${label}: no fetch of a health route`).not.toContain('fetch(');
    }
  });

  it('splits the staging deploy so the hosts deploy before any caller of a host', async () => {
    for (const scaffold of scaffolds) {
      const label = `${scaffold.scenario.slug} (${scaffold.mode})`;
      const split = await stagingSplitOf(scaffold);
      expect(split.jobs, `${label}: the jobs`).toEqual(['split', 'hosts', 'callers', 'rest']);
      expect(split.hosts, `${label}: the hosts`).toEqual((await hostsOf(scaffold)).map((h) => h.path).sort());
      // The callers are the workers the scenario binds to a host's class; a scenario that binds none names none.
      const callers = scaffold.scenario.components
        .filter((c) => (c.bindings ?? []).some((b) => b.kind === 'durable-object'))
        .map((c) => `edge/workers/${c.name}`)
        .sort();
      expect(split.callers, `${label}: the callers the scenario binds`).toEqual(callers);
      expect(split.callersNeed, `${label}: the callers wait for the hosts`).toEqual(['split', 'hosts']);
    }
  });
});

interface ComposeService {
  labels?: string[];
  command?: string[];
  healthcheck?: { test: string[] };
  develop?: { watch: { path: string; target?: string; action: string }[] };
}

async function composeOf(scaffold: GeneratedScaffold): Promise<{ services: Record<string, ComposeService> }> {
  return parseYaml(await readFile(path.join(scaffold.projectDir, 'compose.yaml'), 'utf-8')) as {
    services: Record<string, ComposeService>;
  };
}

/** The staging deploy's jobs, the host and caller paths its split step names, and what the callers job needs. */
async function stagingSplitOf(
  scaffold: GeneratedScaffold,
): Promise<{ jobs: string[]; hosts: string[]; callers: string[]; callersNeed: unknown }> {
  const workflow = parseYaml(
    await readFile(path.join(scaffold.projectDir, '.github/workflows/deploy-staging.yml'), 'utf-8'),
  ) as { jobs: Record<string, { needs?: unknown; steps?: { id?: string; env?: Record<string, string> }[] }> };
  const env = workflow.jobs['split']?.steps?.find((step) => step.id === 'split')?.env ?? {};
  return {
    jobs: Object.keys(workflow.jobs),
    hosts: (JSON.parse(env['HOSTS'] ?? 'null') as string[] | null)?.sort() ?? [],
    callers: (JSON.parse(env['CALLERS'] ?? 'null') as string[] | null)?.sort() ?? [],
    callersNeed: workflow.jobs['callers']?.needs,
  };
}

describe('structure — a caller of a host, bound with `add binding` [structure]', () => {
  const scaffolds: GeneratedScaffold[] = [];
  /** The HTTP worker each scaffold binds to every host's class. */
  const CALLER = 'api';

  /** The hosts the scenario already binds to the caller: the harness has bound them through `add binding`. */
  function boundInScenario(scaffold: GeneratedScaffold): Set<string> {
    const caller = scaffold.scenario.components.find((c) => c.name === CALLER);
    return new Set((caller?.bindings ?? []).filter((b) => b.kind === 'durable-object').map((b) => b.to));
  }

  beforeAll(async () => {
    for (const scenario of HOST_SCENARIOS) {
      for (const scaffold of [
        await generateViaCreate(scenario, { generateLockfile: false }),
        await generateViaAdd(scenario, { generateLockfile: false }),
      ]) {
        scaffolds.push(scaffold);
        const bound = boundInScenario(scaffold);
        for (const host of (await hostsOf(scaffold)).filter((h) => !bound.has(h.name))) {
          await addBinding(
            CALLER,
            { kind: 'durable-object', to: host.name, class: hostClassName(host.name) },
            { projectRoot: scaffold.projectDir },
          );
        }
      }
    }
  }, 600_000);

  afterAll(async () => {
    for (const scaffold of scaffolds) await cleanupDir(scaffold.scenarioDir);
  });

  /** Every scaffold with its hosts; fails when a scenario lost its caller or its hosts. */
  async function eachCaller(): Promise<{ scaffold: GeneratedScaffold; hosts: SpecComponent[]; label: string }[]> {
    expect(HOST_SCENARIOS.length, 'a scenario holding a host').toBeGreaterThan(0);
    expect(scaffolds.length).toBe(HOST_SCENARIOS.length * 2);
    const out = [];
    for (const scaffold of scaffolds) {
      const label = `${scaffold.scenario.slug} (${scaffold.mode}) worker ${CALLER}`;
      expect(scaffold.scenario.components.some((c) => c.name === CALLER && c.role === undefined), label).toBe(true);
      const hosts = await hostsOf(scaffold);
      expect(hosts.length, `${label}: its hosts`).toBeGreaterThan(0);
      out.push({ scaffold, hosts, label });
    }
    return out;
  }

  it("runs each bound host in the caller's container: one -c per host's config and a watch on its src", async () => {
    for (const { scaffold, hosts, label } of await eachCaller()) {
      const service = (await composeOf(scaffold)).services[`worker-${CALLER}`]!;
      expect(service.labels, `${label}: still routed`).toContain('traefik.enable=true');
      const command = service.command ?? [];
      const configs = command.flatMap((arg, i) => (command[i - 1] === '-c' ? [arg] : []));
      expect(configs, `${label}: the configs`).toEqual([
        'wrangler.toml',
        ...hosts.map((h) => `${path.posix.relative(`edge/workers/${CALLER}`, h.path)}/wrangler.toml`),
      ]);
      const synced = (service.develop?.watch ?? []).filter((w) => w.action === 'sync').map((w) => w.path);
      for (const host of hosts) expect(synced, `${label}: watches ${host.path}/src`).toContain(`./${host.path}/src`);
    }
  });

  it("covers each host in the caller's CI paths and names the caller in the staging split", async () => {
    for (const { scaffold, hosts, label } of await eachCaller()) {
      const ci = parseYaml(
        await readFile(path.join(scaffold.projectDir, '.github/workflows', `worker-${CALLER}-ci.yml`), 'utf-8'),
      ) as { on: { push: { paths: string[] }; pull_request: { paths: string[] } } };
      for (const paths of [ci.on.push.paths, ci.on.pull_request.paths]) {
        for (const host of hosts) expect(paths, `${label}: ${host.path} in its CI paths`).toContain(`${host.path}/**`);
      }
      const split = await stagingSplitOf(scaffold);
      expect(split.callers, `${label}: the callers`).toEqual([`edge/workers/${CALLER}`]);
      expect(split.hosts, `${label}: the hosts`).toEqual(hosts.map((h) => h.path).sort());
    }
  });
});
