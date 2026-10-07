/**
 * Scenario matrix for the scaffold-and-execute acceptance suite.
 *
 * Two layers, by cost (execution plan §6):
 *
 *  - T1 (structural, no install) iterates **all 14** entries of `SCENARIOS` —
 *    the 13 §9 verification scenarios:
 *
 *      root-only, single-worker, worker-plus-d1, multi-worker, go-only, multi-go,
 *      frontend-only, multi-frontend, single-postgres, multi-postgres,
 *      multi-schema-d1, mobile-only, full-stack
 *
 *    plus `full-multi-stack`, which T1 sweeps as well because it is the only
 *    scenario with two instances of every multi-instance type.
 *
 *    T1 is essentially free (scaffold-only), so broad scenario coverage there
 *    catches per-shape conditional-generation bugs (a root-only parity audit
 *    surfaced several of these).
 *
 *  - T2/T3 (install + execution, minutes-slow per scaffold) collapse to a
 *    **2-scenario set**: `root-only` (the absence sentinel — catches "scaffold
 *    works with nothing selected" bugs) plus `full-multi-stack` (the superset:
 *    every component type ×2, every database type ×2, exercising every
 *    per-instance assertion §6.7 needs in a single installed scaffold). T2 and
 *    T3 share these two pre-installed scaffolds via the suite's `globalSetup`
 *    — paying the ~12-min `pnpm install` cost once each instead of 12 + 6
 *    times across files.
 *
 *    Rationale: T3 check tests are scenario-agnostic — `worker eslint` doesn't
 *    care if there are 1 or 3 other components in the scaffold, only that a
 *    worker exists to lint. The per-instance assertions F5/F13/F15 need ≥2
 *    instances of each multi-type, which `full-multi-stack` provides.
 *
 * The 14th slot is `full-multi-stack`, NOT the `one-schema-d1` placeholder
 * earlier audits considered — `multi-schema-d1` already exercises the
 * multi-schema path at T1, and the T2/T3 economics make a single superset
 * scaffold the right tool.
 */

import type { ComponentType } from '../src/add.js';
import type { DatabaseType } from '../src/manifest/read.js';

/** A single component to scaffold (programmatic create input shape). */
export interface ScenarioComponent {
  type: ComponentType;
  name: string;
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
   * per §6.7 these MUST assert per-instance check invocation.
   */
  readonly isMultiInstance: boolean;
}

/**
 * The 13 §9 verification scenarios (T1 structural matrix) plus
 * `full-multi-stack` (the T2/T3 superset) — **14** in total. Re-scaffold each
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
    components: [{ type: 'worker', name: 'api' }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'worker-plus-d1',
    description: 'One worker implicitly bound to one D1.',
    components: [{ type: 'worker', name: 'api' }],
    databases: [{ type: 'd1', name: 'main' }],
    isMultiInstance: false,
  },
  {
    slug: 'multi-worker',
    description: 'Two workers — per-instance CI/check invocation.',
    components: [
      { type: 'worker', name: 'api' },
      { type: 'worker', name: 'edge' },
    ],
    databases: [],
    isMultiInstance: true,
  },
  {
    slug: 'go-only',
    description: 'One Go service, no database (stateless Go path).',
    components: [{ type: 'go', name: 'api' }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'multi-go',
    description: 'Two Go services — per-instance CI/check invocation.',
    components: [
      { type: 'go', name: 'api' },
      { type: 'go', name: 'worker' },
    ],
    databases: [],
    isMultiInstance: true,
  },
  {
    slug: 'frontend-only',
    description: 'One frontend, no backend (frontend + e2e only).',
    components: [{ type: 'frontend', name: 'main' }],
    databases: [],
    isMultiInstance: false,
  },
  {
    slug: 'multi-frontend',
    description: 'Two frontends — per-instance CI/check invocation (F13).',
    components: [
      { type: 'frontend', name: 'main' },
      { type: 'frontend', name: 'admin' },
    ],
    databases: [],
    isMultiInstance: true,
  },
  {
    slug: 'single-postgres',
    description: 'One Go service implicitly bound to one postgres DB.',
    components: [{ type: 'go', name: 'api' }],
    databases: [{ type: 'postgres', name: 'main' }],
    isMultiInstance: false,
  },
  {
    slug: 'multi-postgres',
    description:
      'One Go service + two postgres DBs — ambiguous spec leaves the ' +
      'service unbound (F15); per-DB port offsets (F5).',
    components: [{ type: 'go', name: 'api' }],
    databases: [
      { type: 'postgres', name: 'main' },
      { type: 'postgres', name: 'analytics' },
    ],
    isMultiInstance: true,
  },
  {
    slug: 'multi-schema-d1',
    description:
      'One worker + two D1 databases — ambiguous spec leaves the worker ' +
      'unbound (F15); per-DB db:check.',
    components: [{ type: 'worker', name: 'api' }],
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
    description: 'Frontend + worker + Go + D1 — the complete stack.',
    components: [
      { type: 'frontend', name: 'main' },
      { type: 'worker', name: 'api' },
      { type: 'go', name: 'server' },
    ],
    databases: [{ type: 'd1', name: 'main' }],
    isMultiInstance: false,
  },
  {
    slug: 'full-multi-stack',
    description:
      'Superset scenario for the shared T2/T3 install: 2 frontends + 2 ' +
      'workers + 2 Go services + 2 mobile apps + 2 D1 databases + 2 postgres ' +
      'databases. Realistic dual-runtime shape (edge workers w/ D1, Go ' +
      'services w/ postgres, native mobile clients) used by both T2 and T3 so ' +
      'they pay one install cost between them. Multi-instance everywhere so ' +
      'per-instance assertions (F5/F13/F15 + distinct mobile bundle IDs) fire ' +
      'without needing a separate multi-* scaffold. The 2 mobile apps ' +
      '(`rider`, `driver`) get per-instance CI workflows, per-instance lefthook ' +
      'hooks, and distinct reverse-DNS bundle IDs.',
    components: [
      { type: 'frontend', name: 'main' },
      { type: 'frontend', name: 'admin' },
      { type: 'worker', name: 'api' },
      { type: 'worker', name: 'edge' },
      { type: 'go', name: 'server' },
      { type: 'go', name: 'worker' },
      { type: 'mobile', name: 'rider' },
      { type: 'mobile', name: 'driver' },
    ],
    databases: [
      { type: 'd1', name: 'main' },
      { type: 'd1', name: 'audit' },
      { type: 'postgres', name: 'main' },
      { type: 'postgres', name: 'analytics' },
    ],
    isMultiInstance: true,
  },
] as const;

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
