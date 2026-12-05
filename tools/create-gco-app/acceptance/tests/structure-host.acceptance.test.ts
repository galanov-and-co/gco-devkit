/**
 * structure — a host of Durable Object classes (DO plan Phase 27, RFC D2 and §5.3).
 *
 * A worker whose spec entry records `"role": "durable-object"` is a host: its entry re-exports
 * `src/classes.generated.ts` and keeps an empty default export, each class in its "classes" has its own module, a
 * re-export and an `[exports.<Class>]` table in the wrangler region, inherited by every environment, and the host
 * carries no HTTP app and no route. Render-only, on the create and add entry points. Each row fails when no scenario
 * holds a host, so a matrix that loses its hosts cannot pass them vacuously.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classModuleFile, classModuleStem } from '../../src/manifest/classes.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK } from '../../src/generated/marks.js';
import { cleanupDir, generateViaAdd, generateViaCreate, SCENARIOS, type GeneratedScaffold } from '../harness/index.js';

interface SpecComponent {
  type: string;
  name: string;
  path: string;
  role?: string;
  classes?: string[];
}

interface ObservabilityLogs {
  invocation_logs?: boolean;
}

interface EnvTable {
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
      expect(entry, `${label}: the entry re-exports the classes`).toContain("export * from './classes.generated.js';");
      expect(entry, `${label}: the empty default export`).toContain('export default {} satisfies ExportedHandler<Env>;');
      const classesModule = await readFile(path.join(dir, 'src/classes.generated.ts'), 'utf-8');
      const generated = await readFile(path.join(dir, 'src/worker.generated.ts'), 'utf-8');
      for (const cls of host.classes ?? []) {
        expect(classesModule, `${label}: re-exports ${cls}`).toContain(
          `export { ${cls} } from './${classModuleStem(cls)}.js';`,
        );
        expect(await readFile(path.join(dir, classModuleFile(cls)), 'utf-8'), `${label}: ${cls}'s module`).toContain(
          `export class ${cls} extends DurableObject<Env>`,
        );
      }
      expect(generated, `${label}: the generated class list`).toContain(
        `export const classes = [${(host.classes ?? []).map((c) => `'${c}'`).join(', ')}] as const;`,
      );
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

});
