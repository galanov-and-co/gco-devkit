/**
 * structure structural — `docker compose config` (execution plan §6.2, §6.3 structure row,
 * §6.4 no-op rule).
 *
 * For EVERY scenario that produces a `compose.yaml` (all 12 do), this asserts:
 *  - `docker compose config` PARSES it (non-zero exit on a malformed file is a
 *    template bug — `dockerComposeConfig` throws), AND
 *  - the parsed document exposes EXACTLY the expected service keys for that
 *    scenario — derived from its components + databases.
 *  - every frontend and Worker service rebuilds on a change to `i18n/` or
 *    `.gco.spec.json`: its image runs `gco-i18n sync` at build, so the
 *    container never reads either from the host. This is the §6.4
 *    "expected service keys present, not just valid YAML" no-op guard: a check
 *    that only confirmed "valid YAML" would pass on a compose file missing
 *    half its services.
 *
 * Docker-gated: a VISIBLE skip with reason when Docker is unavailable (§6.8) —
 * never a silent pass. `docker compose config` is the one structure check that needs
 * the Docker CLI.
 *
 * Expected service-key derivation (mirrors the scaffolder's compose assembly,
 * `src/scaffold/project-files/compose.ts`):
 *  - `traefik` — always present (the local reverse proxy).
 *  - one `<type>-<name>` service per component: `frontend-<n>`, `worker-<n>`,
 *    `go-<n>`.
 *  - per D1 database: NOTHING on its own. Only the Worker that binds a D1
 *    migrates it, through its worker-scoped `worker-d1-migrate-<worker>-<db>`
 *    and `worker-d1-ready-<worker>` services — emitted only when exactly one
 *    D1 makes the binding unambiguous.
 *  - per postgres database: `postgres-<db>`, `schemas-<db>` (creates its
 *    schemas) and `postgres-migrate-<db>`, plus the shared `migrate-ready`
 *    barrier, which is postgres-only.
 * The `pgdata-<db>-dev` entries are top-level VOLUMES, not services, so they
 * are intentionally absent from the expected service set.
 */

import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertComposeServices,
  cleanupDir,
  dockerComposeConfig,
  generateViaCreate,
  requireCapabilities,
  SCENARIOS,
  scaffoldHas,
  type GeneratedScaffold,
  type Scenario,
} from '../harness/index.js';

/**
 * Derive the exact set of compose SERVICE keys a scenario's `compose.yaml`
 * must expose. Pure function of the scenario shape — no scaffold I/O.
 */
function expectedServiceKeys(scenario: Scenario): string[] {
  const keys = new Set<string>(['traefik']);

  for (const comp of scenario.components) {
    // Mobile is a compose OPT-OUT (design §5.17): a native Expo client has no
    // container in the local stack, so `updateCompose` adds NO service for it.
    // Because this set is asserted for EXACT equality, omitting mobile here is
    // itself the compose-opt-out guard — if the scaffolder ever emitted a
    // `mobile-<name>` service, the set-equality assertion would FAIL.
    if (comp.type === 'mobile') continue;
    keys.add(`${comp.type}-${comp.name}`);
  }

  const d1s = scenario.databases.filter((d) => d.type === 'd1');
  const postgres = scenario.databases.filter((d) => d.type === 'postgres');

  // D1 emits NO top-level `d1-migrate-<db>` service. A D1 is read only by the
  // worker that binds it, and that worker owns its own migration chain against
  // its own `wrangler-state-<worker>` volume. Exactly one D1 in the scenario
  // means every worker binds it implicitly; two or more is ambiguous, so no
  // worker binds anything and NO D1 migration service exists at all. Because
  // this set is asserted for EXACT equality, the omission is itself the guard.
  if (d1s.length === 1) {
    for (const worker of scenario.components.filter((c) => c.type === 'worker')) {
      keys.add(`worker-d1-migrate-${worker.name}-${d1s[0]!.name}`);
      keys.add(`worker-d1-ready-${worker.name}`);
    }
  }
  for (const db of postgres) {
    keys.add(`postgres-${db.name}`);
    keys.add(`schemas-${db.name}`);
    keys.add(`postgres-migrate-${db.name}`);
  }
  // The shared readiness barrier is postgres-only: D1 readiness is per-worker.
  if (postgres.length > 0) {
    keys.add('migrate-ready');
  }
  return [...keys].sort();
}

const dockerGate = requireCapabilities('docker');

describe('structure — docker compose config (all scenarios) [structure]', () => {
  // One generated scaffold per scenario, generated once for the whole file.
  const scaffolds = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      scaffolds.set(
        scenario.slug,
        await generateViaCreate(scenario, { generateLockfile: false }),
      );
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    describe(scenario.slug, () => {
      it('Phase 1 — produces a compose.yaml', async () => {
        const scaffold = scaffolds.get(scenario.slug);
        expect(scaffold, `scaffold for ${scenario.slug}`).toBeDefined();
        expect(await scaffoldHas(scaffold!.projectDir, 'compose.yaml')).toBe(
          true,
        );
      });

      it.skipIf(dockerGate.skip)(
        `parses + exposes expected service keys (${dockerGate.reason})`,
        async () => {
          const scaffold = scaffolds.get(scenario.slug)!;
          // Throws if `docker compose config` exits non-zero (malformed file).
          const config = await dockerComposeConfig(scaffold.projectDir);

          const expected = expectedServiceKeys(scenario);
          // §6.4 no-op guard: the expected set is non-empty (every scenario has
          // at least `traefik`), so this assertion can never vacuously pass.
          expect(expected.length).toBeGreaterThan(0);
          // §6.4: assert exact service keys, not merely "valid YAML".
          assertComposeServices(config, expected);

          // The i18n inputs reach a frontend or Worker only through its image build.
          const syncing = scenario.components.filter(
            (c) => c.type === 'frontend' || c.type === 'worker',
          );
          for (const comp of syncing) {
            const key = `${comp.type}-${comp.name}`;
            const service = config.services[key] as
              | { develop?: { watch?: { action: string; path: string }[] } }
              | undefined;
            // `docker compose config` resolves each path; read it back from the project root.
            const project = path.basename(scaffold.projectDir);
            const rebuilds = (service?.develop?.watch ?? [])
              .filter((rule) => rule.action === 'rebuild')
              .map((rule) => rule.path.slice(rule.path.lastIndexOf(`/${project}/`) + project.length + 2));
            expect(rebuilds, `${key}: rebuild watch rules`).toEqual(
              expect.arrayContaining(['i18n', '.gco.spec.json']),
            );
          }
        },
      );
    });
  }
});
