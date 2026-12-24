/**
 * UNIT — the scenario matrix's own documented shape.
 *
 * WHY THIS EXISTS. `scenarios.ts`'s header carried the scenario count in three
 * places and all three were wrong, in three different directions. A shape
 * the scaffolder now refuses (`multi-postgres`) moved to `REFUSED_SCENARIOS`.
 * A number restated in prose and checked by nothing drifts every time the array
 * changes; these rows make the array the authority.
 *
 * `scenarios.js` is a data module with no runtime dependencies, so this is a
 * leaf import and belongs in the default `pnpm test`.
 */

import { describe, expect, it } from 'vitest';
import { REFUSED_SCENARIOS, SCENARIOS, getScenario, type ScenarioComponent } from './scenarios.js';

/**
 * The required acceptance contract, deliberately independent of `SCENARIOS`.
 * Tests that merely iterate the production array become weaker when an entry is
 * deleted; this inventory keeps every required slug and its material shape
 * anchored even if that deletion is coordinated across generic scenario loops.
 */
const REQUIRED_SCENARIO_SHAPES = [
  { slug: 'root-only', components: [], databases: [] },
  { slug: 'single-worker', components: ['worker:api:/api/user'], databases: [] },
  {
    slug: 'worker-plus-d1',
    components: ['worker:api:/api/user'],
    databases: ['d1:main'],
  },
  {
    slug: 'multi-worker',
    // The two HTTP workers, and both services of `multi-go`, have the addresses of a project from before areas.
    components: ['worker:api', 'worker:edge', 'worker:tenant:durable-object', 'worker:ledger:durable-object:localized'],
    databases: [],
  },
  { slug: 'go-only', components: ['go:api:internal'], databases: [] },
  {
    slug: 'multi-go',
    components: ['go:api', 'go:worker'],
    databases: [],
  },
  { slug: 'website-only', components: ['website:main'], databases: [] },
  {
    slug: 'multi-website',
    components: ['website:main', 'website:admin'],
    databases: [],
  },
  {
    slug: 'single-postgres',
    components: ['go:api:/api/ops'],
    databases: ['postgres:main'],
  },
  {
    slug: 'multi-schema-d1',
    components: ['worker:api:/api/user'],
    databases: ['d1:main', 'd1:audit'],
  },
  { slug: 'mobile-only', components: ['mobile:app'], databases: [] },
  {
    slug: 'full-stack',
    components: ['website:main', 'worker:api:/api/user', 'go:server:/api/ops'],
    databases: ['d1:main'],
  },
  {
    slug: 'full-multi-stack',
    components: [
      'website:main',
      'website:admin',
      // The one worker with the i18n part: the worker i18n rows run on it, and `edge` is the plain shape. `edge` has
      // no public address, and Go service `worker` serves an area nested in that of `api`: run-e2e-checks asks each.
      'worker:api:/api/user:localized',
      'worker:edge:internal',
      // The host `api` binds: build compiles its source in `api`'s typecheck, run calls it from `api`.
      'worker:tenant:durable-object:localized',
      'go:server:/api/ops',
      'go:worker:/api/user/billing',
      'mobile:rider',
      'mobile:driver',
    ],
    databases: ['d1:main', 'd1:audit', 'postgres:main'],
  },
] as const;

/**
 * A scenario component as the inventory above writes it: `type:name`, then its role, the address of its area or
 * `internal`, and `:localized` for the i18n part.
 */
const shapeOf = ({ type, name, localized, role, area, internal }: ScenarioComponent): string =>
  [
    type,
    name,
    ...(role === undefined ? [] : [role]),
    ...(area === undefined ? [] : [`/api/${area}`]),
    ...(internal === true ? ['internal'] : []),
    ...(localized === true ? ['localized'] : []),
  ].join(':');

describe('the acceptance scenario matrix', () => {
  it('carries 13 scenarios: the 12 verification shapes the scaffolder accepts plus full-multi-stack', () => {
    expect(SCENARIOS).toHaveLength(13);
    expect(SCENARIOS.filter((s) => s.slug !== 'full-multi-stack')).toHaveLength(12);
  });

  it('carries the refused shapes, multi-postgres and full-multi-stack-two-postgres, apart from the scaffolded ones', () => {
    expect(REFUSED_SCENARIOS.map((s) => s.slug)).toEqual(['multi-postgres', 'full-multi-stack-two-postgres']);
    for (const refused of REFUSED_SCENARIOS) {
      expect(refused.databases.filter((d) => d.type === 'postgres'), refused.slug).toHaveLength(2);
      expect(SCENARIOS.map((s) => s.slug)).not.toContain(refused.slug);
    }
  });

  it('refuses full-multi-stack plus a second Postgres database, and nothing else', () => {
    const refused = REFUSED_SCENARIOS.find((s) => s.slug === 'full-multi-stack-two-postgres')!;
    const superset = getScenario('full-multi-stack');
    expect(refused.components).toEqual(superset.components);
    expect(refused.components.map(shapeOf)).toContain('worker:api:/api/user:localized');
    expect(refused.databases).toEqual([...superset.databases, { type: 'postgres', name: 'analytics' }]);
  });

  it('gives the i18n part to workers alone', () => {
    for (const scenario of [...SCENARIOS, ...REFUSED_SCENARIOS]) {
      const localized = scenario.components.filter((c) => c.localized === true);
      expect(localized.filter((c) => c.type !== 'worker'), scenario.slug).toEqual([]);
    }
  });

  it('gives a role to workers alone, and holds a host with the i18n part and one without', () => {
    for (const scenario of [...SCENARIOS, ...REFUSED_SCENARIOS]) {
      const withRole = scenario.components.filter((c) => c.role !== undefined);
      expect(withRole.filter((c) => c.type !== 'worker'), scenario.slug).toEqual([]);
    }
    const hosts = SCENARIOS.flatMap((s) => s.components.filter((c) => c.role === 'durable-object'));
    expect(hosts.some((c) => c.localized === true), 'a host with the i18n part').toBe(true);
    expect(hosts.some((c) => c.localized !== true), 'a host without it').toBe(true);
  });

  it("binds full-multi-stack's api to its host's class, and nothing else to anything", () => {
    const bound = [...SCENARIOS, ...REFUSED_SCENARIOS].flatMap((s) =>
      s.components.filter((c) => c.bindings !== undefined).map((c) => ({ slug: s.slug, name: c.name, bindings: c.bindings })),
    );
    const apiToTenant = [{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }];
    expect(bound).toEqual([
      { slug: 'full-multi-stack', name: 'api', bindings: apiToTenant },
      { slug: 'full-multi-stack-two-postgres', name: 'api', bindings: apiToTenant },
    ]);
  });

  it('gives no scaffolded scenario a second Postgres database', () => {
    for (const scenario of SCENARIOS) {
      expect(scenario.databases.filter((d) => d.type === 'postgres').length, scenario.slug).toBeLessThan(2);
    }
  });

  it('retains every required scenario slug and material component/database shape', () => {
    const actual = SCENARIOS.map((scenario) => ({
      slug: scenario.slug,
      components: scenario.components.map(shapeOf),
      databases: scenario.databases.map(({ type, name }) => `${type}:${name}`),
    }));

    expect(actual).toEqual(REQUIRED_SCENARIO_SHAPES);
  });

  it('places full-multi-stack in the 13th slot, last', () => {
    expect(SCENARIOS[12]?.slug).toBe('full-multi-stack');
    expect(SCENARIOS.at(-1)?.slug).toBe('full-multi-stack');
  });

  it('gives every scenario a unique slug', () => {
    const slugs = SCENARIOS.map((s) => s.slug);
    expect(new Set(slugs).size, `duplicate slug in: ${slugs.join(', ')}`).toBe(
      slugs.length,
    );
  });

  it('marks isMultiInstance exactly when a component or database type repeats', () => {
    for (const scenario of SCENARIOS) {
      const counts = new Map<string, number>();
      for (const c of scenario.components) {
        counts.set(`c:${c.type}`, (counts.get(`c:${c.type}`) ?? 0) + 1);
      }
      for (const d of scenario.databases) {
        counts.set(`d:${d.type}`, (counts.get(`d:${d.type}`) ?? 0) + 1);
      }
      const repeats = [...counts.values()].some((n) => n > 1);
      expect(
        scenario.isMultiInstance,
        `${scenario.slug}: isMultiInstance=${scenario.isMultiInstance} but the ` +
          `type counts are ${JSON.stringify([...counts])}`,
      ).toBe(repeats);
    }
  });

  it('getScenario resolves a known slug and throws on an unknown one', () => {
    expect(getScenario('full-multi-stack').slug).toBe('full-multi-stack');
    expect(() => getScenario('no-such-scenario')).toThrow(/Unknown acceptance scenario/);
  });
});
