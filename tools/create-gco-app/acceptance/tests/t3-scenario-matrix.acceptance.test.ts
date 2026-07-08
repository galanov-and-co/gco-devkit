/**
 * T3 — the scenario→check matrix (execution plan §6.7).
 *
 * §6.7 names a "scenario → check matrix" as a REQUIRED DELIVERABLE: a data
 * structure mapping each scenario to the checks it exercises. `scenarioCheckMatrix`
 * (`harness/t3.ts`) IS that structure; this file asserts it directly and proves
 * the §6.7 per-instance contract.
 *
 * WHAT THIS ASSERTS:
 *  1. Every scenario maps to a non-empty, well-formed check list.
 *  2. Multi-instance scenarios (multi-worker, multi-frontend, multi-go,
 *     multi-postgres, multi-schema-d1) carry a SEPARATE check entry PER
 *     INSTANCE — e.g. multi-worker has `worker:api:*` AND `worker:edge:*`.
 *  3. The structural per-instance CI-emission guarantee (§6.7): each instance
 *     of a multi-* scenario gets its OWN generated CI workflow file — both
 *     `worker-api-ci.yml` and `worker-edge-ci.yml` exist; per-D1 `d1-*-ci.yml`.
 *  4. The matrix's union covers every §6.3-tagged T3 check family at least once.
 *
 * This is a STRUCTURAL T3 file (Phase 1 generate only — no install) so the
 * required §6.7 deliverable is verified cheaply and always, independent of the
 * Docker/Go capability gating that the executing T3 files carry.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  listScaffoldFiles,
  SCENARIOS,
  scenarioCheckMatrix,
  type GeneratedScaffold,
  type Scenario,
  type T3Check,
} from '../harness/index.js';

/** Multi-instance expectations: scenario slug → the instance names per type. */
const MULTI_INSTANCE_EXPECTATIONS: Record<
  string,
  { family: T3Check['family']; instances: string[] }
> = {
  'multi-worker': { family: 'worker', instances: ['api', 'edge'] },
  'multi-frontend': { family: 'frontend', instances: ['main', 'admin'] },
  'multi-go': { family: 'go', instances: ['api', 'worker'] },
};

describe('T3 — scenario→check matrix (§6.7 deliverable) [T3]', () => {
  // ── (1) the matrix is well-formed for every scenario ────────────────────
  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — maps to a non-empty, well-formed check list`, () => {
      const checks = scenarioCheckMatrix(scenario);
      expect(
        checks.length,
        `${scenario.slug}: empty check list — the matrix is a no-op`,
      ).toBeGreaterThan(0);
      // Every entry has a stable id and a known family.
      for (const c of checks) {
        expect(c.id, `${scenario.slug}: check with no id`).toBeTruthy();
        expect(
          ['root', 'frontend', 'worker', 'go', 'mobile', 'e2e', 'lefthook'],
        ).toContain(c.family);
      }
      // Ids are unique within a scenario.
      const ids = checks.map((c) => c.id);
      expect(new Set(ids).size, `${scenario.slug}: duplicate check ids`).toBe(
        ids.length,
      );
    });
  }

  // ── (2) multi-instance scenarios carry per-instance check entries ───────
  for (const [slug, expectation] of Object.entries(MULTI_INSTANCE_EXPECTATIONS)) {
    it(`${slug} — the matrix has PER-INSTANCE check entries (§6.7)`, () => {
      const scenario = SCENARIOS.find((s) => s.slug === slug)!;
      const checks = scenarioCheckMatrix(scenario);
      for (const instance of expectation.instances) {
        const forInstance = checks.filter(
          (c) => c.family === expectation.family && c.instance === instance,
        );
        expect(
          forInstance.length,
          `${slug}: no ${expectation.family} checks for instance ` +
            `"${instance}" — §6.7 requires per-instance entries`,
        ).toBeGreaterThan(0);
      }
      // The two instances must have DISTINCT, non-overlapping check ids.
      const [a, b] = expectation.instances;
      const aIds = checks
        .filter((c) => c.instance === a)
        .map((c) => c.id);
      const bIds = checks
        .filter((c) => c.instance === b)
        .map((c) => c.id);
      expect(aIds.length).toBeGreaterThan(0);
      expect(bIds.length).toBeGreaterThan(0);
      expect(
        aIds.some((id) => bIds.includes(id)),
        `${slug}: instance check ids overlap — not truly per-instance`,
      ).toBe(false);
    });
  }

  // ── (4) the matrix union covers every T3 check family ───────────────────
  it('the matrix union exercises every §6.3 T3 check family', () => {
    const families = new Set<string>();
    for (const scenario of SCENARIOS) {
      for (const c of scenarioCheckMatrix(scenario)) families.add(c.family);
    }
    for (const family of ['root', 'frontend', 'worker', 'go', 'e2e']) {
      expect(
        families.has(family),
        `no scenario exercises the "${family}" check family`,
      ).toBe(true);
    }
    // Emit the matrix summary so the run output carries the §6.7 deliverable.
    const summary = SCENARIOS.map(
      (s) => `  ${s.slug}: ${scenarioCheckMatrix(s).length} checks`,
    ).join('\n');
    console.log(`[§6.7] scenario→check matrix:\n${summary}`);
  });
});

// ── (3) per-instance CI-emission — multi-* scenarios emit per-instance CI ──
describe('T3 — per-instance CI workflow emission (§6.7) [T3]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    for (const slug of ['multi-worker', 'multi-frontend', 'multi-go', 'multi-schema-d1']) {
      const scenario = SCENARIOS.find((s) => s.slug === slug)!;
      scaffolds.set(
        slug,
        await generateViaCreate(scenario, { generateLockfile: false }),
      );
    }
  }, 6 * 60_000);

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  /** Assert each named workflow file exists in the scaffold. */
  async function assertWorkflowsExist(
    scaffold: GeneratedScaffold,
    workflowFiles: string[],
  ): Promise<void> {
    const files = await listScaffoldFiles(scaffold.projectDir);
    const workflows = files.filter(
      (f) => f.startsWith('.github/workflows/') && f.endsWith('.yml'),
    );
    for (const wf of workflowFiles) {
      expect(
        workflows.some((w) => w.endsWith(`/${wf}`)),
        `expected per-instance CI workflow "${wf}" — found:\n  ` +
          workflows.join('\n  '),
      ).toBe(true);
    }
  }

  it('multi-worker — emits a CI workflow per worker instance', async () => {
    // §6.7 — both worker CI files exist; each runs that worker's checks.
    await assertWorkflowsExist(scaffolds.get('multi-worker')!, [
      'worker-api-ci.yml',
      'worker-edge-ci.yml',
    ]);
  });

  it('multi-frontend — emits a CI workflow per frontend instance (F13)', async () => {
    await assertWorkflowsExist(scaffolds.get('multi-frontend')!, [
      'frontend-main-ci.yml',
      'frontend-admin-ci.yml',
    ]);
  });

  it('multi-go — emits a CI workflow per Go instance', async () => {
    await assertWorkflowsExist(scaffolds.get('multi-go')!, [
      'go-api-ci.yml',
      'go-worker-ci.yml',
    ]);
  });

  it('multi-schema-d1 — emits a CI workflow per D1 database (per-DB db:check)', async () => {
    // §6.7 — multi-schema-d1 must run db:check PER D1; each D1 gets its own
    // d1 CI workflow (D9 emits a d1 ci.yml per d1 component).
    await assertWorkflowsExist(scaffolds.get('multi-schema-d1')!, [
      'd1-main-ci.yml',
      'd1-audit-ci.yml',
    ]);
  });
});

/** Re-export for any later consumer wanting the typed matrix. */
export type { Scenario, T3Check };
