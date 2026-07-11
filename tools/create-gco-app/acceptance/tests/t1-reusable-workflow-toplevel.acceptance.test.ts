/**
 * T1 structural — reusable-workflow refs are FLAT / top-level.
 *
 * GitHub rejects a reusable-workflow reference that points into a SUBDIRECTORY
 * of `.github/workflows/` — for both the local `./` form and the cross-repo
 * `owner/repo/.github/workflows/…@ref` form — with:
 *   invalid value workflow reference: workflows must be defined at the top
 *   level of the .github/workflows/ directory
 *
 * The devkit's reusables were once nested (`.github/workflows/common/**`), so
 * every scaffolded thin-caller `uses: …/common/<scope>/<action>.yml@v1` failed
 * at compile on GitHub — yet the on-disk harness passed, because
 * `resolveReusable()` only checks that the ref RESOLVES to a file (a
 * subdirectory path does). This guard encodes GitHub's "must be top level"
 * rule LOCALLY: for EVERY scenario, every devkit reusable-workflow `uses:`
 * targeting `…/.github/workflows/` must be FLAT — exactly one path segment (the
 * filename) between `.github/workflows/` and the `@ref`, no subdirectory.
 *
 * No-op guard (§6.4): a "no subdirectory refs" assertion is only meaningful if
 * the scan actually INSPECTED reusable refs. An aggregate assertion requires
 * ≥1 devkit reusable ref across all scenarios, and specifically that the mobile
 * scaffolds contribute the two extracted mobile reusables
 * (`gco-mobile-deploy.yml` / `gco-mobile-e2e-android.yml`).
 *
 * Phase-3 negative: `isFlatDevkitReusableRef` must REJECT a subdirectory ref
 * (`…/common/go/ci.yml@v1`) and ACCEPT a flat one — proving the assertion is
 * not vacuous. See decisions.md, Decision 6, for why this is a dedicated T1
 * file rather than an extension of `t1-ci-command-mapping`.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeScaffoldCi,
  cleanupDir,
  generateViaCreate,
  isDevkitReusableWorkflow,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';

/**
 * A devkit reusable-workflow `uses:` is FLAT iff exactly ONE segment (the
 * filename, `.yml`/`.yaml`) sits between `.github/workflows/` and the `@ref`.
 * Any `/` before the extension means a subdirectory — GitHub rejects it.
 */
const FLAT_DEVKIT_REUSABLE_RE =
  /^galanov-and-co\/gco-devkit\/\.github\/workflows\/[^/]+\.ya?ml@/;

export function isFlatDevkitReusableRef(raw: string): boolean {
  return FLAT_DEVKIT_REUSABLE_RE.test(raw);
}

/** Scenarios whose scaffold ships the extracted mobile thin-callers. */
const MOBILE_SCENARIOS = new Set(['mobile-only', 'full-multi-stack']);

/** Every devkit reusable-workflow `uses:` across a scaffold's workflows. */
async function devkitReusableRefs(projectDir: string): Promise<string[]> {
  const analysis = await analyzeScaffoldCi(projectDir);
  return analysis.perWorkflow
    .flatMap((w) => w.usesRefs.map((r) => r.raw))
    .filter((raw) => isDevkitReusableWorkflow(raw));
}

describe('T1 — reusable-workflow refs are flat / top-level (all scenarios) [T1]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const refsBySlug = new Map<string, string[]>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      const scaffold = await generateViaCreate(scenario, {
        generateLockfile: false,
      });
      scaffolds.set(scenario.slug, scaffold);
      refsBySlug.set(scenario.slug, await devkitReusableRefs(scaffold.projectDir));
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — every devkit reusable ref is flat (no subdirectory)`, () => {
      const refs = refsBySlug.get(scenario.slug) ?? [];
      const nested = refs.filter((raw) => !isFlatDevkitReusableRef(raw));
      expect(
        nested,
        `${scenario.slug}: subdirectory reusable refs (GitHub rejects these): ` +
          nested.join(', '),
      ).toEqual([]);
    });
  }

  it('no-op guard — the scan inspected ≥1 devkit reusable ref, incl. the mobile reusables', () => {
    const all = [...refsBySlug.values()].flat();
    // Not vacuous: at least one devkit reusable ref was actually inspected.
    expect(all.length).toBeGreaterThan(0);

    // The extracted mobile thin-callers contribute the two new reusables.
    const mobileRefs = [...MOBILE_SCENARIOS]
      .flatMap((slug) => refsBySlug.get(slug) ?? []);
    expect(
      mobileRefs.some((r) => r.includes('/gco-mobile-deploy.yml@')),
      'expected a mobile scaffold to reference gco-mobile-deploy.yml',
    ).toBe(true);
    expect(
      mobileRefs.some((r) => r.includes('/gco-mobile-e2e-android.yml@')),
      'expected a mobile scaffold to reference gco-mobile-e2e-android.yml',
    ).toBe(true);
  });

  it('negative — a subdirectory ref fails the flat check, a top-level ref passes', () => {
    // The exact bug class this guard prevents (a Phase-3 regression).
    expect(
      isFlatDevkitReusableRef(
        'galanov-and-co/gco-devkit/.github/workflows/common/go/ci.yml@v1',
      ),
    ).toBe(false);
    expect(
      isFlatDevkitReusableRef(
        'galanov-and-co/gco-devkit/.github/workflows/gco-go-ci.yml@v1',
      ),
    ).toBe(true);
  });
});
