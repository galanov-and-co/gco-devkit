/**
 * Governing-rule mapping — does every CI project-script step map to a
 * real scaffolded `package.json` script / `Makefile` target?
 *
 * This sits ON TOP of `workflows.ts` (which does the parse / resolve / classify)
 * and `structural.ts` (which reads scaffolded scripts / targets / workspaces).
 * It enforces the rule `workflows.ts` states (a check is the same command in CI
 * and locally): for one scaffold it produces a verdict — every `project-script`
 * / `make` `run:` step either MAPS to a real local command or is a VIOLATION.
 *
 * MATRIX STEPS. A `run:` step whose `working-directory` is still
 * `${{ matrix.* }}` after input substitution runs once per matrix entry. Such a
 * step is resolved against the relevant set of scaffolded packages:
 *  - `pnpm` (node) matrix steps  → the release-please packages that have a
 *    `package.json` (the node-gated set — a Go release package legitimately
 *    skips a node-gated `pnpm build` step).
 *  - `make` matrix steps         → all release-please packages.
 * A matrix step that expands to ZERO candidates is "vacuously satisfied" — the
 * matrix is empty / the step is gated off in this scenario; that is NOT a
 * violation (e.g. `upload-artifacts.yml`'s node-gated `pnpm build` in a
 * Go-only project).
 *
 * POSTGRES DATABASE PACKAGES (`server/postgres/<db>`) are excluded from the
 * node matrix-candidate set too: `gco-release-upload-artifacts.yml` types one
 * `postgres` by its path and publishes its migration image without a
 * `pnpm build`, and `gco-release-deploy-staging.yml` skips it. Its own check
 * runs through its concrete-path caller (`postgres-<db>-ci.yml` →
 * `gco-postgres-ci.yml`, `db:check`).
 *
 * MOBILE PACKAGES are excluded from the node matrix-candidate set. Mobile is a
 * `node` release-type (release-please bumps its version), but the scaffolded
 * `release.yml` drops each mobile path from the shared artifact-build +
 * staging-deploy matrix jobs via `strategy.matrix.exclude` (a job-level
 * `if: !startsWith(matrix.path, …)` cannot see the `matrix` context, so it never
 * fired): a native Expo app has no `pnpm run build` dist artifact — it ships via
 * EAS/store from `mobile/deploy.yml`. Likewise the e2e reusable builds only `inputs.website-
 * path`, never a mobile package. So a `pnpm build` matrix step never runs in
 * `mobile/*`, and treating mobile as a candidate would be a false violation
 * (mobile has no `build` script — correctly). Mobile's real CI checks are
 * validated through its OWN per-instance caller (`mobile-<name>-ci.yml` →
 * `gco-mobile-ci.yml`), which passes a CONCRETE `service-path` and therefore
 * maps its scripts (`format:check`/`lint:tsc`/`lint:code`/`test:unit`/
 * `test:integration`) directly — not via this matrix.
 *
 * A `pnpm --filter <pkg>` whose package does not exist in the scaffold IS a
 * violation — the filter names a workspace that was never scaffolded.
 */

import {
  analyzeScaffoldCi,
  resolveStepDirs,
  type RunStep,
  type ScaffoldCiAnalysis,
} from './workflows.js';
import {
  readMakefileTargets,
  readPackageScripts,
  releasePackagePaths,
  scaffoldHas,
  workspacePackageDirs,
} from './structural.js';

/** A single project-script / make step that did NOT map to a real command. */
export interface MappingViolation {
  /** The check name (`lint:tsc`, `quality`, …). */
  readonly check: string;
  /** `'project-script'` or `'make'`. */
  readonly kind: RunStep['kind'];
  /** The scaffold dir whose package.json / Makefile lacked the check. */
  readonly dir: string;
  /** The reusable/caller workflow the step lives in. */
  readonly workflowFile: string;
  /** The CI job key. */
  readonly job: string;
  /** Human-readable explanation. */
  readonly reason: string;
}

/** One project-script / make step that DID map — kept for the no-op proof. */
export interface MappingHit {
  readonly check: string;
  readonly kind: RunStep['kind'];
  readonly dir: string;
}

/** Verdict of the mapping check for one scaffold. */
export interface CiMappingReport {
  /** The underlying parse/resolve/classify analysis. */
  readonly analysis: ScaffoldCiAnalysis;
  /** Project-script / make steps that mapped to a real command. */
  readonly hits: readonly MappingHit[];
  /** Violations — a project-script / make step with no scaffolded counterpart. */
  readonly violations: readonly MappingViolation[];
  /**
   * Matrix steps that expanded to zero candidate packages (gated-off / empty
   * matrix). Surfaced so the test can SEE them — not violations, not silent.
   */
  readonly vacuousMatrixSteps: readonly { check: string; job: string }[];
  /**
   * `pnpm run --if-present <script>` steps whose script a workspace lacks: not
   * violations, since pnpm skips them, but surfaced so the test can fail one
   * whose script no scaffold holds (a misspelt name).
   */
  readonly ifPresentMisses: readonly { check: string; dir: string; job: string }[];
  /** Count of `run:` steps classified as project-script. */
  readonly projectScriptCount: number;
  /** Count of `run:` steps classified as make. */
  readonly makeCount: number;
  /** Count of `run:` steps classified as infra. */
  readonly infraCount: number;
  /** Count of `run:` steps the classifier could not bucket. */
  readonly unknownCount: number;
  /** Total `run:` steps across every workflow + reusable. */
  readonly totalRunSteps: number;
}

/**
 * Run the full mapping check for one already-generated scaffold.
 *
 * @param projectDir absolute scaffold project root.
 */
export async function checkCiMapping(
  projectDir: string,
): Promise<CiMappingReport> {
  const analysis = await analyzeScaffoldCi(projectDir);
  const workspaceByFilter = await workspacePackageDirs(projectDir);
  const releasePkgs = await releasePackagePaths(projectDir);

  // Node release packages = release-please packages that carry a package.json
  // (Go release packages have go.mod + Dockerfile but no package.json), MINUS
  // mobile packages — the shared node artifact-build / staging-deploy matrix
  // drops `mobile/*` via `strategy.matrix.exclude` (see the module header), so a
  // mobile package is never a `pnpm build` matrix candidate. Its scripts are
  // mapped through its own concrete-path caller. A Postgres database package
  // (`server/postgres/<db>`) is released for its migration image: the upload
  // reusable types it `postgres` by its path and builds the image without a
  // `pnpm build`, and the staging deploy skips it, so it is no candidate either.
  const nodeReleasePkgs: string[] = [];
  for (const p of releasePkgs) {
    if (p.startsWith('mobile/') || p.startsWith('server/postgres/')) continue;
    if (await scaffoldHas(projectDir, `${p}/package.json`)) {
      nodeReleasePkgs.push(p);
    }
  }

  const hits: MappingHit[] = [];
  const violations: MappingViolation[] = [];
  const vacuousMatrixSteps: { check: string; job: string }[] = [];
  const ifPresentMisses: { check: string; dir: string; job: string }[] = [];

  for (const step of analysis.projectSteps) {
    const check = step.check;
    if (check === undefined) continue; // defensive — classifier guarantees it

    // A `pnpm --filter` to a workspace that does not exist → violation.
    if (step.pnpmFilter && !workspaceByFilter.has(step.pnpmFilter)) {
      violations.push({
        check,
        kind: step.kind,
        dir: `--filter ${step.pnpmFilter}`,
        workflowFile: relWorkflow(step.workflowFile),
        job: step.job,
        reason:
          `CI step \`pnpm --filter ${step.pnpmFilter} ${check}\` targets a ` +
          `workspace that the scaffold never produced.`,
      });
      continue;
    }

    const matrixCandidates =
      step.kind === 'make' ? releasePkgs : nodeReleasePkgs;
    const dirs = resolveStepDirs(step, workspaceByFilter, matrixCandidates);

    if (dirs.length === 0) {
      // Matrix expanded to nothing → the step does not run in this scenario.
      vacuousMatrixSteps.push({ check, job: step.job });
      continue;
    }

    for (const dir of dirs) {
      if (step.kind === 'make') {
        const targets = await readMakefileTargets(
          projectDir,
          makefileRel(dir),
        );
        if (targets.includes(check)) {
          hits.push({ check, kind: step.kind, dir });
        } else {
          violations.push({
            check,
            kind: step.kind,
            dir,
            workflowFile: relWorkflow(step.workflowFile),
            job: step.job,
            reason:
              `CI step \`make ${check}\` has no matching target in ` +
              `${makefileRel(dir)} (a CI check with no local command).`,
          });
        }
      } else {
        const scripts = await readPackageScripts(projectDir, pkgJsonRel(dir));
        if (check in scripts) {
          hits.push({ check, kind: step.kind, dir });
        } else if (step.ifPresent === true) {
          ifPresentMisses.push({ check, dir, job: step.job });
        } else {
          violations.push({
            check,
            kind: step.kind,
            dir,
            workflowFile: relWorkflow(step.workflowFile),
            job: step.job,
            reason:
              `CI step \`pnpm ${check}\` has no matching script in ` +
              `${pkgJsonRel(dir)} (a CI check with no local command).`,
          });
        }
      }
    }
  }

  const byKind = { infra: 0, 'project-script': 0, make: 0, unknown: 0 };
  for (const s of analysis.allRunSteps) byKind[s.kind]++;

  return {
    analysis,
    hits,
    violations,
    vacuousMatrixSteps,
    ifPresentMisses,
    projectScriptCount: byKind['project-script'],
    makeCount: byKind.make,
    infraCount: byKind.infra,
    unknownCount: byKind.unknown,
    totalRunSteps: analysis.allRunSteps.length,
  };
}

/** A Makefile path scaffold-relative for a given dir. */
function makefileRel(dir: string): string {
  return dir === '.' || dir === '' ? 'Makefile' : `${dir}/Makefile`;
}

/** A package.json path scaffold-relative for a given dir. */
function pkgJsonRel(dir: string): string {
  return dir === '.' || dir === '' ? 'package.json' : `${dir}/package.json`;
}

/** Shorten an absolute workflow path to its `.github/workflows/…` tail. */
function relWorkflow(absPath: string): string {
  const idx = absPath.indexOf('/.github/');
  return idx === -1 ? absPath : absPath.slice(idx + 1);
}
