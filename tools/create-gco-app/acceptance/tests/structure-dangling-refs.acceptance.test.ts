/**
 * structure structural — no dangling file references (execution plan §6.2, §6.6
 * "no dangling file refs"; the F4-class check).
 *
 * For EVERY scenario, asserts that no template emitted a reference to a
 * file/dir the scaffold did not actually produce. Concretely: every Dockerfile
 * `COPY <src>` referenced by `compose.yaml`'s `build:` blocks must resolve to a
 * path that EXISTS inside that build's context.
 *
 * This is the durable replacement for the F4 bug — the frontend Dockerfile's
 * ungated `COPY packages/ ./packages/` failing when a pure-frontend scaffold
 * has no `packages/` dir. `findDanglingComposeBuildRefs` is context-aware: the
 * Go service builds with `context: ./server/api`, so its `COPY go.mod ./` is
 * checked against `server/api/`, not the project root — a naive root-relative
 * scan would mis-report.
 *
 * No-op guard (§6.4): a "no dangling refs" assertion is only meaningful if the
 * scan actually INSPECTED Dockerfiles. Each scenario that has buildable
 * services also asserts `scannedDockerfiles > 0`; `root-only` (traefik only,
 * no `build:` blocks) is the documented exception and asserts zero.
 *
 * Build-time artifacts a clean pre-install scaffold legitimately lacks
 * (`pnpm-lock.yaml`) are NOT flagged — `findDanglingComposeBuildRefs` ignores
 * them by default (§6.8).
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  findDanglingComposeBuildRefs,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';

/**
 * Count how many distinct Dockerfiles a scaffold's `compose.yaml` `build:`
 * blocks reference — the "did real work" denominator for the no-op guard.
 */
async function countBuildDockerfiles(projectDir: string): Promise<number> {
  let doc: unknown;
  try {
    doc = parseYaml(
      await readFile(path.join(projectDir, 'compose.yaml'), 'utf-8'),
    );
  } catch {
    return 0;
  }
  if (!doc || typeof doc !== 'object') return 0;
  const services = (doc as { services?: unknown }).services;
  if (!services || typeof services !== 'object') return 0;
  const dockerfiles = new Set<string>();
  for (const svc of Object.values(services)) {
    if (!svc || typeof svc !== 'object') continue;
    const build = (svc as { build?: unknown }).build;
    if (build && typeof build === 'object') {
      const df = (build as { dockerfile?: unknown }).dockerfile;
      dockerfiles.add(typeof df === 'string' ? df : 'Dockerfile');
    }
  }
  return dockerfiles.size;
}

/**
 * Scenarios whose compose has NO buildable services (traefik image only).
 * `mobile-only` joins `root-only` here: mobile is a compose opt-out (design
 * §5.17), so a mobile-only project's compose.yaml carries only `traefik` and
 * no `build:` blocks — the same build-less shape as root-only.
 */
const NO_BUILD_SCENARIOS = new Set(['root-only', 'mobile-only']);

describe('structure — no dangling Dockerfile COPY refs (all scenarios) [structure]', () => {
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
    it(`${scenario.slug} — every compose build COPY source exists`, async () => {
      const scaffold = scaffolds.get(scenario.slug)!;
      const dockerfileCount = await countBuildDockerfiles(scaffold.projectDir);

      // §6.4 no-op guard — the scan must have inspected real Dockerfiles
      // (except the documented build-less scenario).
      if (NO_BUILD_SCENARIOS.has(scenario.slug)) {
        expect(dockerfileCount).toBe(0);
      } else {
        expect(
          dockerfileCount,
          `${scenario.slug}: expected ≥1 buildable service in compose.yaml`,
        ).toBeGreaterThan(0);
      }

      const dangling = await findDanglingComposeBuildRefs(scaffold.projectDir);
      expect(
        dangling,
        `dangling COPY refs in ${scenario.slug}: ` +
          dangling.map((d) => `${d.source} → ${d.reference}`).join(', '),
      ).toEqual([]);
    });
  }
});
