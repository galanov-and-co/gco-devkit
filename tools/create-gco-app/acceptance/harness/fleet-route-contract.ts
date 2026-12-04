/**
 * DA-12's fleet-route map: the 33 fleet-routable jobs from target-runner-topology.md plus
 * `gco-issue-reference.yml#issue-reference` (gco-devkit#631), `gco-frontend-ci.yml#deploy_dry_run`
 * (the no-install deploy check), `gco-postgres-ci.yml#check` (a Postgres database package's generated
 * files, gco-devkit#948) and the `gco-website-*` twins of the frontend jobs (RFC §6 rename step 1), keyed `<workflow>#<job>`, or
 * `<repo>/.github/workflows/<workflow>#<job>` for another repository's.
 *
 * A leaf module, shared by the runner-class contract (which checks every local route against it) and the
 * fleet-cache contract (which must read every local fleet job it names).
 */
import type { RunnerRoute } from './runner-class.js';

export const FLEET_ROUTE_CONTRACT: ReadonlyMap<string, RunnerRoute> = new Map<string, RunnerRoute>([
  ["gco-secret-scan.yml#secret-scan", "FLEET"],
  ["gco-issue-reference.yml#issue-reference", "FLEET"],
  ["gco-osv-scan.yml#osv-scan", "FLEET"],
  ["gco-semgrep.yml#semgrep", "FLEET"],
  ["gco-doctor.yml#doctor", "FLEET"],
  ["gco-d1-ci.yml#build", "FLEET"],
  ["gco-postgres-ci.yml#check", "FLEET"],
  ["gco-frontend-psi.yml#psi_analysis", "FLEET"],
  ["gco-website-psi.yml#psi_analysis", "FLEET"],
  ["gco-openapi-ci.yml#quality", "FLEET"],
  ["gco-openapi-ci.yml#manifest-gate", "FLEET"],
  ["gco-mobile-ci.yml#lint", "FLEET"],
  ["gco-mobile-ci.yml#unit-tests", "FLEET"],
  ["gco-mobile-ci.yml#integration-tests", "FLEET"],
  ["gco-workers-ci.yml#build", "FLEET"],
  ["gco-workers-ci.yml#unit-tests", "FLEET"],
  ["gco-workers-ci.yml#integration-tests", "FLEET"],
  ["gco-workers-ci.yml#lint", "FLEET"],
  ["gco-workers-ci.yml#bundle-size", "FLEET"],
  ["gco-frontend-ci.yml#setup", "FLEET"],
  ["gco-frontend-ci.yml#build_frontend", "FLEET"],
  ["gco-frontend-ci.yml#unit_tests", "FLEET"],
  ["gco-frontend-ci.yml#integration_tests", "FLEET"],
  ["gco-frontend-ci.yml#lint_checks", "FLEET"],
  ["gco-frontend-ci.yml#accessibility_tests", "FLEET"],
  ["gco-frontend-ci.yml#seo_validation", "FLEET"],
  ["gco-frontend-ci.yml#page_weight_budgets", "FLEET"],
  ["gco-frontend-ci.yml#deploy_dry_run", "FLEET"],
  ["gco-website-ci.yml#setup", "FLEET"],
  ["gco-website-ci.yml#build_website", "FLEET"],
  ["gco-website-ci.yml#unit_tests", "FLEET"],
  ["gco-website-ci.yml#integration_tests", "FLEET"],
  ["gco-website-ci.yml#lint_checks", "FLEET"],
  ["gco-website-ci.yml#accessibility_tests", "FLEET"],
  ["gco-website-ci.yml#seo_validation", "FLEET"],
  ["gco-website-ci.yml#page_weight_budgets", "FLEET"],
  ["gco-website-ci.yml#deploy_dry_run", "FLEET"],
  ["gco-e2e-ci.yml#lint", "FLEET"],
  ["gco-e2e-ci.yml#e2e_tests", "FLEET"],
  ["gco-e2e-ci.yml#e2e_shards", "FLEET"],
  ["gco-e2e-ci.yml#e2e_report", "FLEET"],
  ["gco-go-ci.yml#quality", "FLEET"],
  ["gco-go-ci.yml#docker-build", "FLEET"],
  ["devkit-ci.yml#setup", "FLEET"],
  ["devkit-ci.yml#test", "FLEET"],
  ["devkit-ci.yml#ci", "FLEET"],
  ["devkit-ci.yml#renovate-config", "FLEET"],
  ["devkit-ci.yml#expo-doctor-canary", "FLEET"],
  ["devkit-ci.yml#acceptance-parity", "FLEET"],
  ["devkit-ci.yml#acceptance", "FLEET"],
  ["devkit-ci.yml#planner", "FLEET"],
  ["devkit-ci.yml#acceptance-ledger", "FLEET"],
  ["devkit-ci.yml#release-gate", "FLEET"],
  ["devkit-acceptance-nightly.yml#planner", "FLEET"],
  ["devkit-acceptance-nightly.yml#acceptance", "FLEET"],
  ["devkit-acceptance-nightly.yml#acceptance-ledger", "FLEET"],
  ["devkit-renovate-records.yml#write", "FLEET"],
  ["gco-infra/.github/workflows/ci.yml#quality", "FLEET"],
  ["gco-iam/.github/workflows/utils-ci.yml#quality", "FLEET"],
]);
