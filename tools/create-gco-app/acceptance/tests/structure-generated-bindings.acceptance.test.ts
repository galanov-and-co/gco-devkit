/**
 * structure — each Worker's bindings live in its generated file and its `wrangler.toml` region alone.
 *
 * `create-gco-app add` rewrites `src/worker.generated.ts` whole and the marked region at the end of `wrangler.toml`,
 * and nothing else of a Worker's when it binds a database. So in every scenario, on both entry points, the generated
 * file opens with its mark and lists the manifest's D1 bindings in order (a durable-object binding is no D1); the region is closed, holds every env's
 * D1 blocks for exactly those bindings, and no D1 block sits outside it; and `checkProject` finds nothing, which also
 * holds each workflow file create-gco-app writes to its marks. Each D1 the manifest records journals in
 * `__d1_migrations`, set in every block of its package's `wrangler.toml` and of each bound Worker's region. Render-only.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENERATED_TS_MARK } from '../../src/generated/marks.js';
import { splitRegion } from '../../src/generated/region.js';
import { boundDatabaseNames } from '../../src/manifest/bindings.js';
import { checkProject } from '../../src/manifest/check.js';
import { readManifest } from '../../src/manifest/read.js';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';

/** The D1 binding names of the top level and each `[env.<name>]` of a parsed TOML table. */
function d1BindingsByEnv(toml: Record<string, unknown>): Record<string, string[]> {
  const namesOf = (table: unknown): string[] =>
    ((table as { d1_databases?: { binding: string }[] } | undefined)?.d1_databases ?? []).map(
      (b) => b.binding,
    );
  const envs = (toml['env'] ?? {}) as Record<string, unknown>;
  return {
    '': namesOf(toml),
    ...Object.fromEntries(Object.entries(envs).map(([env, table]) => [env, namesOf(table)])),
  };
}

describe('structure — Worker bindings in the generated file and the wrangler region [structure]', () => {
  const scaffolds: GeneratedScaffold[] = [];
  const scenarios = SCENARIOS.filter((s) => s.components.some((c) => c.type === 'worker'));

  beforeAll(async () => {
    for (const scenario of scenarios) {
      scaffolds.push(await generateViaCreate(scenario, { generateLockfile: false }));
      scaffolds.push(await generateViaAdd(scenario, { generateLockfile: false }));
    }
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of scaffolds) await cleanupDir(scaffold.scenarioDir);
  });

  it('covers a Worker bound to no D1 and one bound to a D1', async () => {
    const counts = new Set<number>();
    for (const scaffold of scaffolds) {
      const { spec } = await readManifest(scaffold.projectDir);
      for (const worker of spec.components.filter((c) => c.type === 'worker'))
        counts.add(boundDatabaseNames(worker).length);
    }
    expect([...counts]).toEqual(expect.arrayContaining([0, 1]));
  });

  it('lists the manifest bindings in the generated file and every env block of the region, and nowhere else', async () => {
    let workers = 0;
    for (const scaffold of scaffolds) {
      const { spec } = await readManifest(scaffold.projectDir);
      for (const worker of spec.components.filter((c) => c.type === 'worker')) {
        const label = `${scaffold.scenario.slug} (${scaffold.mode}) ${worker.name}`;
        // A durable-object binding names a host, never a database: only the D1 bindings render here.
        const expected = boundDatabaseNames(worker).map((name) => `DB_${name.toUpperCase()}`);
        const dir = path.join(scaffold.projectDir, worker.path);

        const generated = await readFile(path.join(dir, 'src/worker.generated.ts'), 'utf-8');
        expect(generated.split('\n')[0], `${label}: mark`).toBe(GENERATED_TS_MARK);
        expect(
          [...generated.matchAll(/name: '([^']+)', kind: 'd1'/g)].map((m) => m[1]),
          `${label}: file`,
        ).toEqual(expected);

        const wranglerFile = path.join(worker.path, 'wrangler.toml');
        const { before, region, after } = splitRegion(
          await readFile(path.join(dir, 'wrangler.toml'), 'utf-8'),
          wranglerFile,
        );
        expect(after, `${label}: the region ends the file`).toBe('');
        // A region with no binding holds no env table at all; each env it holds binds what the manifest binds.
        const inRegion = { '': [], staging: [], production: [], ...d1BindingsByEnv(parse(region)) };
        expect(inRegion, `${label}: region`).toEqual({
          '': expected,
          staging: expected,
          production: expected,
        });
        const outside = d1BindingsByEnv(parse(before));
        expect(Object.values(outside).flat(), `${label}: no D1 block outside the region`).toEqual(
          [],
        );
        workers++;
      }
    }
    expect(workers).toBeGreaterThan(0);
  });

  it("journals each D1 in __d1_migrations in every block of its package and of each bound Worker's region", async () => {
    /** Each D1 block's `<env> <binding> <migrations_table>` of a `wrangler.toml` text. */
    const journals = (text: string): string[] => {
      interface Block {
        binding: string;
        migrations_table?: string;
      }
      const toml = parse(text) as { d1_databases?: Block[]; env?: Record<string, { d1_databases?: Block[] }> };
      const line = (env: string) => (b: Block) => `${env} ${b.binding} ${b.migrations_table ?? '-'}`;
      return [
        ...(toml.d1_databases ?? []).map(line('top')),
        ...Object.entries(toml.env ?? {}).flatMap(([env, table]) => (table.d1_databases ?? []).map(line(env))),
      ];
    };
    let databases = 0;
    for (const scaffold of scaffolds) {
      const { spec } = await readManifest(scaffold.projectDir);
      for (const db of spec.databases.filter((d) => d.type === 'd1')) {
        const label = `${scaffold.scenario.slug} (${scaffold.mode}) ${db.name}`;
        expect(db, `${label}: recorded`).toHaveProperty('migrationsTable', '__d1_migrations');
        const pkg = journals(await readFile(path.join(scaffold.projectDir, db.path, 'wrangler.toml'), 'utf-8'));
        expect(pkg.length, `${label}: package blocks`).toBeGreaterThan(0);
        expect(pkg.filter((l) => !l.endsWith(' __d1_migrations')), `${label}: package`).toEqual([]);
        for (const worker of spec.components.filter((c) => c.type === 'worker' && boundDatabaseNames(c).includes(db.name))) {
          const file = path.join(worker.path, 'wrangler.toml');
          const { region } = splitRegion(await readFile(path.join(scaffold.projectDir, file), 'utf-8'), file);
          const own = journals(region).filter((l) => l.split(' ')[1] === `DB_${db.name.toUpperCase()}`);
          expect(own, `${label}: ${worker.name} region`).toEqual([
            'top DB_' + db.name.toUpperCase() + ' __d1_migrations',
            'staging DB_' + db.name.toUpperCase() + ' __d1_migrations',
            'production DB_' + db.name.toUpperCase() + ' __d1_migrations',
          ]);
        }
        databases++;
      }
    }
    expect(databases).toBeGreaterThan(0);
  });

  it('passes checkProject, workflow marks included', async () => {
    for (const scaffold of scaffolds) {
      const manifest = await readManifest(scaffold.projectDir);
      expect(
        await checkProject(scaffold.projectDir, manifest),
        `${scaffold.scenario.slug} (${scaffold.mode})`,
      ).toEqual([]);
    }
  });

  it('renders the same generated file and region on both entry points', async () => {
    for (const scenario of scenarios) {
      const [created, added] = [
        scaffolds.find((s) => s.scenario === scenario && s.mode === 'create')!,
        scaffolds.find((s) => s.scenario === scenario && s.mode === 'add')!,
      ];
      const { spec } = await readManifest(created.projectDir);
      for (const worker of spec.components.filter((c) => c.type === 'worker')) {
        for (const file of ['src/worker.generated.ts', 'wrangler.toml']) {
          const read = (s: GeneratedScaffold): Promise<string> =>
            readFile(path.join(s.projectDir, worker.path, file), 'utf-8');
          const [a, b] = await Promise.all([read(created), read(added)]);
          const part = (text: string): string =>
            file === 'wrangler.toml' ? splitRegion(text, file).region : text;
          expect(part(b), `${scenario.slug} ${worker.name} ${file}`).toBe(part(a));
        }
      }
    }
  });
});
