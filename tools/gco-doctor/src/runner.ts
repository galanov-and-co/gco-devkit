import type { ProjectManifest } from './manifest.js';
import { assetsRule } from './rules/assets.js';
import { bindingParityRule } from './rules/binding-parity.js';
import { dbStructureRule } from './rules/db-structure.js';
import { deployRule } from './rules/deploy.js';
import { expoNotifierRule } from './rules/expo-notifier.js';
import { gooseVersionRule } from './rules/goose-version.js';
import { i18nRule } from './rules/i18n.js';
import { projectProfileRule } from './rules/project-profile.js';
import { scaffoldRule } from './rules/scaffold.js';
import { seoRule } from './rules/seo.js';
import { supplyChainGateRule } from './rules/supply-chain-gate.js';
import type { Rule, RuleResult } from './types.js';

/**
 * `expo-notifier` (H1) is registered HERE and nowhere else, and the registration is the
 * whole of it — the rule itself has been complete and tested since it was written.
 *
 * IT COULD NOT BE REGISTERED BEFORE THE SCHEDULED CALLER IT REQUIRES COULD EXIST. The
 * rule errors on any repository whose workspace declares a named catalog pinning `expo`
 * and that carries no `schedule:`-triggered caller of `gco-mobile-expo-adoptable.yml`.
 * Every scaffold `create-gco-app` emitted with a mobile component was in exactly that
 * state until the caller template shipped, so registering it any earlier turned devkit's
 * OWN acceptance suite red — observed: `run-root-checks.acceptance.test.ts > gco-doctor —
 * PASSES once placeholders are replaced` failed with `catalogs.mobile pins expo, but no
 * workflow schedules the adoptable-SDK notifier`, on a scaffold that had done nothing
 * wrong.
 *
 * THE CALLER SHIPPING IS NOT WHAT DISCHARGED IT, AND BELIEVING OTHERWISE LEFT A HOLE.
 * `templates/.github/workflows/common/expo-adoptable.yml.eta` is gated on a mobile
 * component by `shouldRenderCommonWorkflow`, but the `catalogs:` block was emitted
 * whenever ANY named catalog existed — which was always. Catalog unconditional, caller
 * mobile-gated: every website-only, worker-only and go-only scaffold was therefore born
 * with an unclearable error on a REQUIRED check, and would have stayed that way
 * permanently, because no later step closes a window the caller was never able to close.
 *
 * What discharges it is the pair being derived from ONE condition:
 * `dependencies/named-catalogs.ts` drops the mobile-only catalogs (`expo`, `mobile`) from
 * a project with no mobile component, and `shouldRenderCommonWorkflow` gates the caller
 * on the same `hasMobileComponent`. `catalogs.expo` present is now equivalent to a mobile
 * component present, which is exactly the pair this rule reads together.
 *
 * The `it()` in `tests/expo-notifier.unit.test.ts` that asserted the deliberate ABSENCE
 * was inverted in the same change. A test asserting the absence of something that is now
 * present is not a stale test, it is a failing one — and leaving it to be discovered by
 * the runner is how a deferral outlives its reason.
 */
/**
 * `supply-chain-gate` is the CI half of the dependency-maturity guard, and registering it
 * here is what makes it a control at all: the developer-local `check-maturity-gate.mjs`
 * is wired only into a project's root `quality:local`, WHICH NO CI JOB INVOKES. This
 * binary reports `checks / Project Standards Check`, a required check.
 *
 * It is BREAKING and ships as a MAJOR. It fails on input that passed before, and
 * consuming repositories resolve this package through a caret — a minor would arrive with
 * no Renovate pull request, on the next lockfile regeneration for any unrelated reason.
 * The major is what makes its arrival a deliberate human act.
 *
 * Its three-state applicability is what keeps that blast radius honest: a repository with
 * no mobile component and no gate receives one `warn` and its exit status is unchanged.
 */
export const rules: Rule[] = [
  scaffoldRule,
  assetsRule,
  seoRule,
  dbStructureRule,
  i18nRule,
  projectProfileRule,
  expoNotifierRule,
  supplyChainGateRule,
  deployRule,
  gooseVersionRule,
  bindingParityRule,
];

/** Run all rules (or a single named rule) in parallel and collect their results. */
export async function runRules(
  projectRoot: string,
  manifest: ProjectManifest,
  ruleName?: string,
): Promise<RuleResult[]> {
  const selected = ruleName ? rules.filter((r) => r.name === ruleName) : rules;
  if (ruleName && selected.length === 0) {
    throw new Error(
      `Unknown rule: ${ruleName}. Available: ${rules.map((r) => r.name).join(', ')}`,
    );
  }
  const batches = await Promise.all(selected.map((r) => r.run(projectRoot, manifest)));
  return batches.flat();
}
