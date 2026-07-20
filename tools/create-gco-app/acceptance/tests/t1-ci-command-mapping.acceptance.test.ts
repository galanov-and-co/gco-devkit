/**
 * T1 structural — CI command extraction & the §2 governing-rule mapping check
 * (execution plan §6.2, §6.6, §2).
 *
 * THE §2 RULE. "Every check must be auto-invoked somewhere, and is the SAME
 * command in CI and locally." A scaffolded `.github/workflows/*.yml` is a thin
 * caller — its real `run:` steps live in the devkit's reusable workflows
 * (`.github/workflows/gco-*.yml`). So a CI job can run `pnpm run lint:tsc` /
 * `make quality` against a script/target the scaffolder never emitted, and a
 * content-only test of the scaffold would never catch it.
 *
 * WHAT THIS ASSERTS, for EVERY scenario:
 *  1. The harness analyzer (`checkCiMapping` → `analyzeScaffoldCi`) parses every
 *     generated caller workflow, resolves every `uses: …/common/**@v1` to the
 *     reusable workflow file in the devkit checkout, recurses, and collects +
 *     classifies every `run:` step as infra / project-script / make / unknown.
 *  2. EVERY classified `project-script` / `make` step maps to a REAL script in
 *     the correct scaffolded `package.json` (root, the named workspace, or —
 *     for `pnpm --filter` — the filtered workspace) or a real `Makefile`
 *     target. An unmapped step is a §2 violation → the test FAILS.
 *  3. §6.4 no-op guard — the analysis must have actually FOUND and classified
 *     `run:` steps (every scenario yields dozens) and produced ≥1 successful
 *     mapping. A check that vacuously passed on zero steps would be worthless.
 *  4. Every reusable-workflow `uses:` that pointed into the devkit `common/**`
 *     RESOLVED to a real file — an unresolved reusable-workflow ref is itself a
 *     dangling-reference bug.
 *
 * Classification ambiguity (documented per the task brief): a `run:` body can
 * have many lines; the classifier keys off the first non-comment command line.
 * `pnpm install` → infra; `pnpm <script>` / `pnpm run <script>` / `make
 * <target>` → project check; `pnpm exec <bin>` / `npx <tool>` / `go install` /
 * shell (`jq`, `grep`, `curl`, `for` loops) → infra or `unknown`. `unknown`
 * steps are SURFACED (asserted-on below), never silently ignored — in these
 * scaffolds every `unknown` is release/deploy shell glue (jq metadata
 * derivation, artifact extraction), none a project check.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkCiMapping,
  cleanupDir,
  generateViaCreate,
  SCENARIOS,
  type CiMappingReport,
  type GeneratedScaffold,
} from '../harness/index.js';

describe('T1 — CI command ⇒ scaffolded command mapping (§6.6 / §2) [T1]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const reports = new Map<string, CiMappingReport>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      const scaffold = await generateViaCreate(scenario, {
        generateLockfile: false,
      });
      scaffolds.set(scenario.slug, scaffold);
      reports.set(scenario.slug, await checkCiMapping(scaffold.projectDir));
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    describe(scenario.slug, () => {
      it('§6.4 — the analyzer found and classified real run: steps', () => {
        const report = reports.get(scenario.slug)!;
        // Every scenario emits ≥1 reusable workflow with dozens of `run:`
        // steps — a zero here means the parser/resolver silently failed.
        expect(
          report.totalRunSteps,
          `${scenario.slug}: no run: steps extracted — analyzer is a no-op`,
        ).toBeGreaterThan(0);
        // At least one step must be a project-script or make target — else the
        // mapping assertion below would be vacuous.
        expect(
          report.projectScriptCount + report.makeCount,
          `${scenario.slug}: no project-script/make steps classified`,
        ).toBeGreaterThan(0);
        // And the mapping must have actually succeeded for ≥1 step.
        expect(
          report.hits.length,
          `${scenario.slug}: zero successful CI⇒command mappings`,
        ).toBeGreaterThan(0);
      });

      it('every reusable-workflow uses: resolved to a real file', () => {
        const report = reports.get(scenario.slug)!;
        const unresolved = report.analysis.perWorkflow.flatMap(
          (w) => w.unresolvedReusables,
        );
        expect(
          unresolved,
          `${scenario.slug}: unresolved reusable-workflow refs — ` +
            unresolved.join(', '),
        ).toEqual([]);
        // The analyzer must have resolved at least one reusable workflow —
        // otherwise it never read the files that hold the real `run:` steps.
        const resolved = report.analysis.perWorkflow.flatMap(
          (w) => w.resolvedReusables,
        );
        expect(
          resolved.length,
          `${scenario.slug}: no reusable workflows resolved`,
        ).toBeGreaterThan(0);
      });

      it('§2 — every CI project-script / make step maps to a local command', () => {
        const report = reports.get(scenario.slug)!;
        const detail = report.violations
          .map(
            (v) =>
              `  - [${v.kind}] ${v.check} (${v.job} @ ${v.workflowFile}): ` +
              v.reason,
          )
          .join('\n');
        expect(
          report.violations,
          `${scenario.slug}: ${report.violations.length} §2 violation(s) — ` +
            `a CI check with no scaffolded local command:\n${detail}`,
        ).toEqual([]);
      });

      it('classifier produced no unbucketed PROJECT-looking steps', () => {
        // `unknown` steps are allowed (release/deploy shell glue), but they are
        // surfaced here so a regression that mis-classifies a real project
        // check as `unknown` (thus skipping the §2 check for it) is visible.
        const report = reports.get(scenario.slug)!;
        const unknownPnpm = report.analysis.allRunSteps.filter(
          (s) =>
            s.kind === 'unknown' &&
            /^\s*pnpm\s+(?!install|i\b|exec|dlx)/m.test(s.run),
        );
        expect(
          unknownPnpm.map((s) => `${s.job}: ${s.stepName}`),
          `${scenario.slug}: a \`pnpm\`-invoking step was classified ` +
            `'unknown' — it may be an unchecked project script`,
        ).toEqual([]);
      });

      // Phase 4 — the input-gated `pnpm run lint:svelte` step in
      // gco-frontend-ci.yml (conditional on the `svelte` workflow input) must
      // still MAP to each scaffolded frontend's lint:svelte script. The §2 "no
      // violations" assertion above cannot catch a step the analyzer silently
      // DROPPED — an unmapped-but-uncollected step produces no violation (a
      // silent hole). So assert the pairing POSITIVELY: a `lint:svelte` hit is
      // present for every frontend instance, proving the analyzer collected the
      // `if: inputs.svelte`-gated run step AND the scaffold emits the script.
      const frontends = scenario.components.filter(
        (c) => c.type === 'frontend',
      );
      if (frontends.length > 0) {
        it('the input-gated lint:svelte CI step maps to each frontend lint:svelte script', () => {
          const report = reports.get(scenario.slug)!;
          for (const fe of frontends) {
            const dir = `frontend/${fe.name}`;
            const hit = report.hits.find(
              (h) => h.check === 'lint:svelte' && h.dir === dir,
            );
            expect(
              hit,
              `${scenario.slug}: the conditional \`pnpm run lint:svelte\` step ` +
                `in gco-frontend-ci.yml did not map to ${dir}/package.json — ` +
                `either the analyzer dropped the \`if: inputs.svelte\`-gated ` +
                `run step (a silent hole) or the scaffold stopped emitting the ` +
                `lint:svelte script.`,
            ).toBeDefined();
          }
        });
      }
    });
  }

  // A single explicit no-op-disproof for the headline scenario: report the
  // exact run-step counts so the suite output proves the §6.6 check did work.
  it('full-stack — reports a non-trivial classified run-step inventory', () => {
    const report = reports.get('full-stack')!;
    // These thresholds are deliberately well below the observed counts
    // (~104 total run steps, ~40 project/make) so the suite stays stable while
    // still proving the analyzer is non-vacuous.
    expect(report.totalRunSteps).toBeGreaterThanOrEqual(40);
    expect(report.projectScriptCount + report.makeCount).toBeGreaterThanOrEqual(
      20,
    );
    expect(report.makeCount).toBeGreaterThanOrEqual(1); // `make quality`
    expect(report.hits.length).toBeGreaterThanOrEqual(20);
    // Emit the inventory so a human reading CI output can see real work done.
    console.log(
      `[§6.6] full-stack run-step inventory — total=${report.totalRunSteps} ` +
        `project-script=${report.projectScriptCount} make=${report.makeCount} ` +
        `infra=${report.infraCount} unknown=${report.unknownCount} ` +
        `mapped=${report.hits.length} violations=${report.violations.length} ` +
        `vacuous-matrix=${report.vacuousMatrixSteps.length}`,
    );
  });
});
