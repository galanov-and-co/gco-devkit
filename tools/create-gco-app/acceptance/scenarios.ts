/**
 * Scenario matrix for the scaffold-and-execute acceptance suite.
 *
 * Two layers, by cost:
 *
 *  - structure (structural, no install) iterates **all 13** entries of `SCENARIOS` —
 *    the 12 verification scenarios:
 *
 *      root-only, single-worker, worker-plus-d1, multi-worker, go-only, multi-go,
 *      website-only, multi-website, single-postgres, multi-schema-d1,
 *      mobile-only, full-stack
 *
 *    plus `full-multi-stack`, which structure sweeps as well because it is the only
 *    scenario with two instances of every multi-instance type.
 *
 *    The 13th shape, `multi-postgres`, is in `REFUSED_SCENARIOS`: a project
 *    has one Postgres database, so the scaffolder must refuse it by name. So is
 *    `full-multi-stack-two-postgres`, the superset's shape before that rule.
 *
 *    The structure tier is essentially free (scaffold-only), so broad scenario coverage there
 *    catches per-shape conditional-generation bugs (a root-only parity audit
 *    surfaced several of these).
 *
 *  - build/run (install + execution, minutes-slow per scaffold) collapse to a
 *    **2-scenario set**: `root-only` (the absence sentinel — catches "scaffold
 *    works with nothing selected" bugs) plus `full-multi-stack` (the superset:
 *    every component type ×2, D1 ×2 and the one Postgres database both Go
 *    services share, exercising every
 *    per-instance assertion in a single installed scaffold). Build and
 *    run share these two pre-installed scaffolds via the suite's `globalSetup`
 *    — paying the ~12-min `pnpm install` cost once each instead of 12 + 6
 *    times across files.
 *
 *    Rationale: run check tests are scenario-agnostic — `worker eslint` doesn't
 *    care if there are 1 or 3 other components in the scaffold, only that a
 *    worker exists to lint. The per-instance assertions need ≥2
 *    instances of each multi-type, which `full-multi-stack` provides.
 *
 * The last slot is `full-multi-stack`, NOT the `one-schema-d1` placeholder
 * earlier audits considered — `multi-schema-d1` already exercises the
 * multi-schema path at the structure tier, and the build/run economics make a single superset
 * scaffold the right tool.
 */

import type { BindingTarget, ComponentType } from '../src/add.js';
import type { DatabaseType } from '../src/manifest/read.js';
import type { WorkerRole } from '../src/engine/template.js';

/** A single component to scaffold (programmatic create input shape). */
export interface ScenarioComponent {
  type: ComponentType;
  name: string;
  /**
   * A worker that takes the i18n part (`create --i18n <worker>`, `add worker <name> --i18n`). Named apart from
   * `GenerateOptions.i18n`, the spec's language block.
   */
  localized?: true;
  /**
   * A worker's role when it is not `http`: `durable-object` makes it a host of Durable Object classes
   * (`create --durable-object <host>`, `add durable-object <host>`), its one class named after it.
   */
  role?: Exclude<WorkerRole, 'http'>;
  /**
   * What the worker binds after the scenario is generated, in order, each through `add binding` (`addBinding`): a
   * caller of a host binds the host's class here. The create and add entry points apply them; the CLI one refuses them.
   */
  bindings?: readonly BindingTarget[];
  /**
   * A backend's API area (`create --area <component>=<area>`, `add worker <name> --area <area>`): it serves at
   * `/api/<area>`. A backend with neither this nor `internal` has the address of a project from before areas.
   */
  area?: string;
  /** A backend with no public address (`create --internal <component>`, `add worker <name> --internal`). */
  internal?: true;
  /**
   * A website's own host, at whose root it serves (`create --website-domain <website>=<host>`,
   * `add website <name> --domain <host>`). Missing, the website serves on the project's domain.
   */
  domain?: string;
}

/** A single database to scaffold. */
export interface ScenarioDatabase {
  type: DatabaseType;
  name: string;
}

/**
 * Declarative description of one acceptance scenario. The harness's
 * generation helpers consume this directly — slug names the temp dir,
 * `components`/`databases` drive `createProject()` / `addComponent()`.
 */
export interface Scenario {
  /** Stable kebab-case identifier — also the temp-dir name. */
  readonly slug: string;
  /** Human-readable purpose, surfaced in skip/failure messages. */
  readonly description: string;
  /** Components to scaffold (order preserved for `add`-path replay). */
  readonly components: readonly ScenarioComponent[];
  /** Databases to scaffold (added before components, mirroring createProject). */
  readonly databases: readonly ScenarioDatabase[];
  /**
   * True when the scenario has ≥2 instances of any one component/db type —
   * these MUST assert per-instance check invocation, so a check that runs
   * only the first instance cannot pass.
   */
  readonly isMultiInstance: boolean;
}

/**
 * `full-multi-stack`'s components, which its refused two-Postgres shape repeats. The host `tenant` comes after the
 * HTTP workers and `api` binds its class: `api`'s typecheck compiles the host's source, and its dev container runs
 * the host beside it. The backends hold each kind of address: an area, a nested one of another component's area, and
 * none (`edge`).
 */
const FULL_MULTI_STACK_COMPONENTS: readonly ScenarioComponent[] = [
  { type: 'website', name: 'main' },
  { type: 'website', name: 'admin' },
  {
    type: 'worker',
    name: 'api',
    area: 'user',
    localized: true,
    bindings: [{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }],
  },
  { type: 'worker', name: 'edge', internal: true },
  { type: 'worker', name: 'tenant', role: 'durable-object', localized: true },
  { type: 'go', name: 'server', area: 'ops' },
  { type: 'go', name: 'worker', area: 'user/billing' },
  { type: 'mobile', name: 'rider' },
  { type: 'mobile', name: 'driver' },
];

/**
 * The 12 verification scenarios the scaffolder accepts (structure-tier
 * matrix) plus `full-multi-stack` (the build/run superset) — **13** in total. Re-scaffold each
 * into its own isolated temp dir (NOT the shared `.scaffolded-dev-app/`).
 *
 * `scenarios.unit.test.ts` pins that count against the array, so these comments
 * cannot drift from it again — three of them had, in three different directions.
 */
export const SCENARIOS: readonly Scenario[] = [
  {
    slug: 'root-only',
    description: 'Bare project — no components, no databases.',
    components: [],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'single-worker',
    description: 'One worker, no database (stateless worker path).',
    components: [{ type: 'worker', name: 'api', area: 'user' }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'worker-plus-d1',
    description: 'One worker implicitly bound to one D1.',
    components: [{ type: 'worker', name: 'api', area: 'user' }],
    databases: [{ type: 'd1', name: 'main' }],
    isMultiInstance: false,
  },
  {
    slug: 'multi-worker',
    description:
      'Two HTTP workers — per-instance CI/check invocation — and two hosts of Durable Object classes, which ' +
      'the structure host rows read: `tenant` without the i18n part, `ledger` with it. The workers have the ' +
      'addresses of a project from before areas.',
    components: [
      { type: 'worker', name: 'api' },
      { type: 'worker', name: 'edge' },
      { type: 'worker', name: 'tenant', role: 'durable-object' },
      { type: 'worker', name: 'ledger', role: 'durable-object', localized: true },
    ],
    databases: [],
    isMultiInstance: true,
  },
  {
    slug: 'go-only',
    description: 'One Go service with no public address and no database (stateless Go path, no API spec in packages/openapi).',
    components: [{ type: 'go', name: 'api', internal: true }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'multi-go',
    description:
      'Two Go services — per-instance CI/check invocation — with the addresses of a project from before areas.',
    components: [
      { type: 'go', name: 'api' },
      { type: 'go', name: 'worker' },
    ],
    databases: [],
    isMultiInstance: true,
  },
  {
    slug: 'website-only',
    description: 'One website, no backend (website + e2e only).',
    components: [{ type: 'website', name: 'main' }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'multi-website',
    description: 'Two websites — per-instance CI/check invocation.',
    components: [
      { type: 'website', name: 'main' },
      { type: 'website', name: 'admin' },
    ],
    databases: [],
    isMultiInstance: true,
  },
  {
    slug: 'single-postgres',
    description: 'One Go service implicitly bound to one postgres DB.',
    components: [{ type: 'go', name: 'api', area: 'ops' }],
    databases: [{ type: 'postgres', name: 'main' }],
    isMultiInstance: false,
  },
  {
    slug: 'multi-schema-d1',
    description:
      'One worker + two D1 databases — ambiguous spec leaves the worker ' +
      'unbound; per-DB db:check.',
    components: [{ type: 'worker', name: 'api', area: 'user' }],
    databases: [
      { type: 'd1', name: 'main' },
      { type: 'd1', name: 'audit' },
    ],
    isMultiInstance: true,
  },
  {
    slug: 'mobile-only',
    description:
      'One mobile (Expo/React Native) component, no backend — the absence ' +
      'shapes a mobile-only project has: NO compose service (compose opt-out) ' +
      'and NO packages/openapi package (mobile consumes APIs via the openapi ' +
      '`calls:` graph, generating its react-query client in-place).',
    components: [{ type: 'mobile', name: 'app' }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'full-stack',
    description: 'Website + worker + Go + D1 — the complete stack.',
    components: [
      { type: 'website', name: 'main' },
      { type: 'worker', name: 'api', area: 'user' },
      { type: 'go', name: 'server', area: 'ops' },
    ],
    databases: [{ type: 'd1', name: 'main' }],
    isMultiInstance: false,
  },
  {
    slug: 'full-multi-stack',
    description:
      'Superset scenario for the shared build/run install: 2 websites + 2 ' +
      'workers + 2 Go services + 2 mobile apps + 2 D1 databases + the one ' +
      'postgres database, which both Go services bind. Realistic dual-runtime ' +
      'shape (edge workers w/ D1, Go services sharing postgres, native mobile ' +
      'clients) used by both build and run so they pay one install cost between ' +
      'them. Multi-instance everywhere so per-instance assertions (per-website and ' +
      'per-database checks, distinct mobile bundle IDs) fire ' +
      'without needing a separate multi-* scaffold. The 2 mobile apps ' +
      '(`rider`, `driver`) get per-instance CI workflows, per-instance lefthook ' +
      'hooks, and distinct reverse-DNS bundle IDs. Worker `api` takes the i18n ' +
      'part and `edge` does not, so each worker shape is the first of its kind. ' +
      'Host `tenant` holds a Durable Object class, takes the i18n part as `api` ' +
      'does, and `api` binds its class. Go service `worker` serves an area ' +
      'nested in that of `api`, and `edge` has no public address.',
    components: FULL_MULTI_STACK_COMPONENTS,
    databases: [
      { type: 'd1', name: 'main' },
      { type: 'd1', name: 'audit' },
      { type: 'postgres', name: 'main' },
    ],
    isMultiInstance: true,
  },
] as const;

/**
 * The shared `full-multi-stack` scaffold's worker bound to a D1 after generation, each D1 with its migration. The
 * scenario binds none: with two D1s, `create` binds no worker to either. `global-setup.ts` binds this one to
 * both, so the generated D1 session and migration tests run in `run-worker-checks`, not skipped.
 */
export const SHARED_D1_BINDINGS = {
  worker: 'edge',
  migrations: [
    { database: 'main', file: '0001_main_notes.sql', sql: 'CREATE TABLE main_notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);\n' },
    { database: 'audit', file: '0001_audit_events.sql', sql: 'CREATE TABLE audit_events (id INTEGER PRIMARY KEY, kind TEXT NOT NULL);\n' },
  ],
} as const;

/** A shape the scaffolder must refuse, and what each entry point's refusal must say. */
export interface RefusedScenario {
  readonly slug: string;
  readonly description: string;
  readonly components: readonly ScenarioComponent[];
  readonly databases: readonly ScenarioDatabase[];
  /** The `createProject()` refusal. */
  readonly createRefusal: RegExp;
  /** The refusal of the incremental `add` that would break the rule. */
  readonly addRefusal: RegExp;
}

/**
 * Shapes the scaffolder refuses by name. The structure tier asserts each entry point refuses
 * them (`structure-refused-scenarios`), so the refusal cannot regress into a scaffold.
 */
export const REFUSED_SCENARIOS: readonly RefusedScenario[] = [
  {
    slug: 'multi-postgres',
    description:
      'One Go service + two postgres DBs. A project has one Postgres ' +
      'database (a hub tenant has one): both create and add database refuse ' +
      'the second and name `add schema` for a new module.',
    components: [{ type: 'go', name: 'api', area: 'ops' }],
    databases: [
      { type: 'postgres', name: 'main' },
      { type: 'postgres', name: 'analytics' },
    ],
    createRefusal:
      /^--postgres names "main" and "analytics": a project has one Postgres database.*\(create-gco-app add schema main <schema>\)\. A component that needs a Postgres database of its own belongs in a second app\.$/,
    addRefusal:
      /^This project has Postgres database "main", and "analytics" would be a second: .*\(create-gco-app add schema main <schema>\)\. A component that needs a Postgres database of its own belongs in a second app\.$/,
  },
  {
    slug: 'full-multi-stack-two-postgres',
    description:
      'The superset shape before a project had one Postgres database: ' +
      '`full-multi-stack` with a second postgres database, `analytics`. Both ' +
      'create and add database refuse it; the D1 named `main` puts ' +
      '`--type postgres` in the `add schema` they name.',
    components: FULL_MULTI_STACK_COMPONENTS,
    databases: [
      { type: 'd1', name: 'main' },
      { type: 'd1', name: 'audit' },
      { type: 'postgres', name: 'main' },
      { type: 'postgres', name: 'analytics' },
    ],
    createRefusal:
      /^--postgres names "main" and "analytics": a project has one Postgres database.*\(create-gco-app add schema main <schema> --type postgres\)\. A component that needs a Postgres database of its own belongs in a second app\.$/,
    addRefusal:
      /^This project has Postgres database "main", and "analytics" would be a second: .*\(create-gco-app add schema main <schema> --type postgres\)\. A component that needs a Postgres database of its own belongs in a second app\.$/,
  },
] as const;

/**
 * `scenario` with its worker `name` taking the i18n part, for a file that scaffolds its own worker and reads what
 * only the part renders. Throws when the scenario has no such worker.
 */
export function withLocalizedWorker(scenario: Scenario, name: string): Scenario {
  if (!scenario.components.some((c) => c.type === 'worker' && c.name === name)) {
    throw new Error(`Acceptance scenario "${scenario.slug}" has no worker "${name}" to give the i18n part.`);
  }
  return {
    ...scenario,
    components: scenario.components.map((c) =>
      c.type === 'worker' && c.name === name ? { ...c, localized: true as const } : c,
    ),
  };
}

/** Look up a scenario by slug; throws if unknown (typo guard for tests). */
export function getScenario(slug: string): Scenario {
  const scenario = SCENARIOS.find((s) => s.slug === slug);
  if (!scenario) {
    throw new Error(
      `Unknown acceptance scenario "${slug}". Known: ${SCENARIOS.map((s) => s.slug).join(', ')}.`,
    );
  }
  return scenario;
}
