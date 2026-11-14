/**
 * structure structural — scaffolded reusable-workflow calls honour GitHub's caller↔callee
 * contract (flat top-level refs + input/secret interface alignment).
 *
 * A scaffolded thin-caller job (`jobs.<x>.uses: …/gco-<scope>-<action>.yml@v1`)
 * must satisfy the SAME rules GitHub enforces at compile time. Two classes of
 * violation are "valid on disk, rejected by GitHub" — the on-disk harness
 * (`unresolvedReusables`) only checks that a `uses:` resolves to a file, and
 * `actionlint` cannot read a private cross-repo `@v1` reusable to validate its
 * interface. This guard re-implements those compile rules locally against the
 * on-disk reusable (which, for the scaffold, IS this devkit checkout):
 *
 *  1. TOP-LEVEL — every devkit reusable `uses:` is flat (one segment before the
 *     `@ref`, no subdirectory). GitHub: "workflows must be defined at the top
 *     level of the .github/workflows/ directory".
 *  2. INPUTS — every key in the caller's `with:` is a declared `workflow_call`
 *     input, and every `required` input without a `default` is provided.
 *  3. SECRETS — for an explicit `secrets:` block (not `inherit`), every key is a
 *     declared secret and every `required` secret is mapped.
 *
 * No-op guard (§6.4): asserts ≥1 reusable call was inspected, incl. the two
 * mobile reusables. See decisions.md, Decision 6, for why this is a dedicated
 * structure file.
 *
 * SCOPE — this file is the SCAFFOLD-facing half only. The devkit-facing half
 * (that devkit's own reusables declare what they claim, and that the rules
 * reject genuine mismatches) reads `DEVKIT_ROOT` and inlined fixtures, never a
 * scaffold, and lives in `devkit-reusable-workflow-contract.unit.test.ts` so the
 * default `pnpm test` gates it. Both halves call the same functions from
 * `harness/reusable-contract.ts` — the rules exist once.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';
// GitHub's compile rules, shared with `devkit-reusable-workflow-contract.unit.test.ts`
// — which exercises the same functions against devkit's own reusables and against
// inlined fixtures. One parser, one validator, one flat-ref regex.
import {
  interfaceFor,
  isFlatDevkitReusableRef,
  refFilename,
  reusableCalls,
  validateInterface,
  type ReusableCall,
} from '../harness/reusable-contract.js';

/** Scenarios whose scaffold ships the extracted mobile thin-callers. */
const MOBILE_SCENARIOS = new Set(['mobile-only', 'full-multi-stack']);

// ─── Suite ──────────────────────────────────────────────────────────────────────

describe('structure — scaffolded reusable-workflow calls honour the caller↔callee contract (all scenarios) [structure]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const callsBySlug = new Map<string, ReusableCall[]>();
  const flatViolations = new Map<string, string[]>();
  const interfaceViolations = new Map<string, string[]>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      const scaffold = await generateViaCreate(scenario, {
        generateLockfile: false,
      });
      scaffolds.set(scenario.slug, scaffold);
      const calls = await reusableCalls(scaffold.projectDir);
      callsBySlug.set(scenario.slug, calls);

      const flat: string[] = [];
      const iface: string[] = [];
      for (const call of calls) {
        if (!isFlatDevkitReusableRef(call.ref)) {
          flat.push(`${call.callerFile}#${call.jobKey} → ${call.ref}`);
        }
        const declared = await interfaceFor(call.ref);
        if (declared) {
          for (const problem of validateInterface(call, declared)) {
            iface.push(
              `${call.callerFile}#${call.jobKey} → ${refFilename(call.ref)}: ${problem}`,
            );
          }
        }
      }
      flatViolations.set(scenario.slug, flat);
      interfaceViolations.set(scenario.slug, iface);
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — reusable calls are flat and satisfy the reusable interface`, () => {
      expect(
        flatViolations.get(scenario.slug) ?? [],
        `${scenario.slug}: subdirectory reusable refs (GitHub rejects these): ` +
          (flatViolations.get(scenario.slug) ?? []).join(', '),
      ).toEqual([]);
      expect(
        interfaceViolations.get(scenario.slug) ?? [],
        `${scenario.slug}: caller↔reusable interface mismatches: ` +
          (interfaceViolations.get(scenario.slug) ?? []).join('; '),
      ).toEqual([]);
    });
  }

  it('no-op guard — inspected ≥1 reusable call, incl. the two mobile reusables', () => {
    const all = [...callsBySlug.values()].flat();
    expect(all.length).toBeGreaterThan(0);
    const mobileRefs = [...MOBILE_SCENARIOS]
      .flatMap((slug) => callsBySlug.get(slug) ?? [])
      .map((c) => c.ref);
    expect(
      mobileRefs.some((r) => r.includes('/gco-mobile-deploy.yml@')),
      'expected a mobile scaffold to call gco-mobile-deploy.yml',
    ).toBe(true);
    expect(
      mobileRefs.some((r) => r.includes('/gco-mobile-e2e-android.yml@')),
      'expected a mobile scaffold to call gco-mobile-e2e-android.yml',
    ).toBe(true);
  });
});
