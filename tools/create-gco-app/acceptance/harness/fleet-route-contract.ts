/**
 * DA-12's fleet-route map: the 33 fleet-routable jobs from target-runner-topology.md plus
 * `gco-issue-reference.yml#issue-reference` (gco-devkit#631), keyed `<workflow>#<job>`, or
 * `<repo>/.github/workflows/<workflow>#<job>` for another repository's.
 *
 * A leaf module, shared by the runner-class contract (which checks every local route against it) and the
 * fleet-cache contract (which must read every local fleet job it names).
 */
import type { RunnerRoute } from './runner-class.js';

export const FLEET_ROUTE_CONTRACT: ReadonlyMap<string, RunnerRoute> = new Map<string, RunnerRoute>([
  ["gco-secret-scan.yml#secret-scan", "LIGHT"],
  ["gco-issue-reference.yml#issue-reference", "LIGHT"],
  ["gco-osv-scan.yml#osv-scan", "LIGHT"],
  ["gco-semgrep.yml#semgrep", "GENERAL"],
  ["gco-doctor.yml#doctor", "LIGHT"],
  ["gco-d1-ci.yml#build", "LIGHT"],
  ["gco-frontend-psi.yml#psi_analysis", "LIGHT"],
  ["gco-openapi-ci.yml#quality", "LIGHT"],
  ["gco-openapi-ci.yml#manifest-gate", "LIGHT"],
  ["gco-mobile-ci.yml#lint", "GENERAL"],
  ["gco-mobile-ci.yml#unit-tests", "GENERAL"],
  ["gco-mobile-ci.yml#integration-tests", "GENERAL"],
  ["gco-workers-ci.yml#build", "GENERAL"],
  ["gco-workers-ci.yml#unit-tests", "GENERAL"],
  ["gco-workers-ci.yml#integration-tests", "GENERAL"],
  ["gco-workers-ci.yml#lint", "LIGHT"],
  ["gco-workers-ci.yml#bundle-size", "LIGHT"],
  ["gco-frontend-ci.yml#setup", "LIGHT"],
  ["gco-frontend-ci.yml#build_frontend", "GENERAL"],
  ["gco-frontend-ci.yml#unit_tests", "GENERAL"],
  ["gco-frontend-ci.yml#integration_tests", "GENERAL"],
  ["gco-frontend-ci.yml#lint_checks", "LIGHT"],
  ["gco-frontend-ci.yml#accessibility_tests", "GENERAL"],
  ["gco-frontend-ci.yml#seo_validation", "LIGHT"],
  ["gco-frontend-ci.yml#page_weight_budgets", "LIGHT"],
  ["gco-e2e-ci.yml#lint", "LIGHT"],
  ["gco-e2e-ci.yml#e2e_tests", "MEDIUM"],
  ["gco-go-ci.yml#quality", "MEDIUM"],
  ["gco-go-ci.yml#docker-build", "GENERAL"],
  ["devkit-ci.yml#ci", "MEDIUM"],
  ["devkit-ci.yml#renovate-config", "LIGHT"],
  ["devkit-ci.yml#expo-doctor-canary", "MEDIUM"],
  ["gco-infra/.github/workflows/ci.yml#quality", "LIGHT"],
  ["gco-iam/.github/workflows/utils-ci.yml#quality", "GENERAL"],
]);
