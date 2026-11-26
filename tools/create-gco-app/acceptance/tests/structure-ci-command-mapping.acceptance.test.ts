/**
 * structure — CI command extraction & the §2 governing-rule mapping check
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
  classifyRunStep,
  cleanupDir,
  generateViaCreate,
  readPackageScripts,
  SCENARIOS,
  workspacePackageDirs,
  type CiMappingReport,
  type GeneratedScaffold,
} from '../harness/index.js';

/** One `pnpm <script>` reference made by an `&&`-chained package.json script. */
interface CompositeScriptRef {
  /** Scaffold-relative `package.json` holding the composite script */
  readonly pkg: string;
  /** The composite script's own name */
  readonly script: string;
  /** The script name it chains to */
  readonly reference: string;
  /** Where the reference must resolve — the same package, or a `--filter`ed one */
  readonly resolvesIn: string;
}

/**
 * Every `pnpm <script>` invoked from an `&&`-chained script in any scaffolded
 * `package.json`, split into those that resolve and those that do not.
 *
 * WHY THIS IS NOT COVERED BY THE §2 MAPPING ABOVE. That check classifies steps
 * invoked from a workflow `run:`. A composite script — `performance:all`,
 * `quality:local`, `lint:all`, `test:all` — is invoked by a developer, a
 * lefthook hook, or another script, never directly by CI, so no `run:` step
 * names it and the analyzer cannot reach it by construction. Renaming a script
 * without updating the composites that chain it therefore leaves every
 * structural and CI test green while shipping a scaffold whose `quality:local`
 * dies with `ERR_PNPM_NO_SCRIPT`.
 *
 * `make` segments are deliberately out of scope: the scaffold's only one is
 * `cd <dir> && make quality`, whose target lives in a Makefile in a DIFFERENT
 * directory, which a same-package rule cannot model. A `--filter`ed reference is
 * resolved against the filtered workspace; an unresolvable filter (a glob) is
 * skipped rather than reported, since it names no single package. A reference
 * run with `--if-present` resolves or is a no-op, so it is never dangling.
 */
async function collectCompositeScriptRefs(
  projectDir: string,
): Promise<{ refs: CompositeScriptRef[]; dangling: CompositeScriptRef[] }> {
  const dirByPackageName = await workspacePackageDirs(projectDir);
  const dirs = ['.', ...new Set(dirByPackageName.values())];
  const scriptsByDir = new Map<string, Record<string, string>>();
  for (const dir of dirs) {
    scriptsByDir.set(
      dir,
      await readPackageScripts(
        projectDir,
        dir === '.' ? 'package.json' : `${dir}/package.json`,
      ),
    );
  }

  const refs: CompositeScriptRef[] = [];
  const dangling: CompositeScriptRef[] = [];

  for (const [dir, scripts] of scriptsByDir) {
    for (const [script, body] of Object.entries(scripts)) {
      if (!body.includes('&&')) continue;
      for (const segment of body.split('&&')) {
        const { kind, check, pnpmFilter, ifPresent } = classifyRunStep(segment.trim());
        if (kind !== 'project-script' || check === undefined) continue;

        let resolvesIn = dir;
        if (pnpmFilter !== undefined) {
          const filtered = dirByPackageName.get(pnpmFilter);
          if (filtered === undefined) continue; // a glob, not one package
          resolvesIn = filtered;
        }

        const ref: CompositeScriptRef = {
          pkg: dir === '.' ? 'package.json' : `${dir}/package.json`,
          script,
          reference: check,
          resolvesIn,
        };
        refs.push(ref);
        // `pnpm run --if-present <s>` skips an absent script: a Worker without the i18n part has no `i18n:sync`.
        if (ifPresent !== true && !(check in (scriptsByDir.get(resolvesIn) ?? {}))) dangling.push(ref);
      }
    }
  }

  return { refs, dangling };
}

describe('structure — CI command ⇒ scaffolded command mapping (§6.6 / §2) [structure]', () => {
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

      it('every &&-chained `pnpm <script>` resolves to a script in the same package.json', async () => {
        const { refs, dangling } = await collectCompositeScriptRefs(
          scaffolds.get(scenario.slug)!.projectDir,
        );

        // §6.4 no-op guard — any scaffold with a component ships composite
        // scripts (`lint:all`, `test:all`, `quality:local`, `performance:all`).
        // Zero references means the scan stopped seeing them and the assertion
        // below would pass against nothing.
        if (scenario.components.length > 0) {
          expect(
            refs.length,
            `${scenario.slug}: no composite \`pnpm <script>\` references found — ` +
              `the scan is vacuous`,
          ).toBeGreaterThan(0);
        }

        const detail = dangling
          .map(
            (d) =>
              `  - ${d.pkg} → "${d.script}" chains \`pnpm ${d.reference}\`, ` +
              `which is not a script in ${d.resolvesIn}/package.json`,
          )
          .join('\n');
        expect(
          dangling,
          `${scenario.slug}: ${dangling.length} composite script reference(s) ` +
            `point at a script that does not exist — the scaffold ships a ` +
            `command that dies with ERR_PNPM_NO_SCRIPT:\n${detail}`,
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
      // gco-website-ci.yml (conditional on the `svelte` workflow input) must
      // still MAP to each scaffolded website's lint:svelte script. The §2 "no
      // violations" assertion above cannot catch a step the analyzer silently
      // DROPPED — an unmapped-but-uncollected step produces no violation (a
      // silent hole). So assert the pairing POSITIVELY: a `lint:svelte` hit is
      // present for every website instance, proving the analyzer collected the
      // `if: inputs.svelte`-gated run step AND the scaffold emits the script.
      const websites = scenario.components.filter(
        (c) => c.type === 'website',
      );
      if (websites.length > 0) {
        it('the input-gated lint:svelte CI step maps to each website lint:svelte script', () => {
          const report = reports.get(scenario.slug)!;
          for (const fe of websites) {
            const dir = `website/${fe.name}`;
            const hit = report.hits.find(
              (h) => h.check === 'lint:svelte' && h.dir === dir,
            );
            expect(
              hit,
              `${scenario.slug}: the conditional \`pnpm run lint:svelte\` step ` +
                `in gco-website-ci.yml did not map to ${dir}/package.json — ` +
                `either the analyzer dropped the \`if: inputs.svelte\`-gated ` +
                `run step (a silent hole) or the scaffold stopped emitting the ` +
                `lint:svelte script.`,
            ).toBeDefined();
          }
        });
      }
    });
  }

  // A `pnpm run --if-present <script>` step is skipped wherever its script is
  // absent, so the per-scenario §2 check never flags it. A misspelt script
  // (`i18n:synk`) would be absent everywhere: fail one that maps in no scenario.
  it('every --if-present CI step maps to a script in at least one scenario', () => {
    const mapped = new Set(
      [...reports.values()].flatMap((r) => r.hits.map((h) => h.check)),
    );
    const neverMapped = [
      ...new Set(
        [...reports.values()].flatMap((r) =>
          r.ifPresentMisses
            .filter((m) => !mapped.has(m.check))
            .map((m) => `${m.check} (${m.job})`),
        ),
      ),
    ];
    expect(
      neverMapped,
      'an --if-present CI step whose script no scaffold holds',
    ).toEqual([]);
  });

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
