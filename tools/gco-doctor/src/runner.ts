import type { Rule, RuleResult } from './types.js';
import type { ProjectManifest } from './manifest.js';
import { scaffoldRule } from './rules/scaffold.js';
import { assetsRule } from './rules/assets.js';
import { seoRule } from './rules/seo.js';
import { dbStructureRule } from './rules/db-structure.js';
import { i18nRule } from './rules/i18n.js';
import { projectProfileRule } from './rules/project-profile.js';
import { expoNotifierRule } from './rules/expo-notifier.js';

/**
 * `expo-notifier` (H1) is registered HERE and nowhere else, and the registration is the
 * whole of it — the rule itself has been complete and tested since it was written.
 *
 * IT COULD NOT BE REGISTERED BEFORE THE SCHEDULED CALLER IT REQUIRES COULD EXIST. The
 * rule errors on any repository whose workspace declares a named catalog pinning `expo`
 * and that carries no `schedule:`-triggered caller of `gco-mobile-expo-adoptable.yml`.
 * Every scaffold `create-gco-app` emitted with a mobile component was in exactly that
 * state until the caller template shipped, so registering it any earlier turned devkit's
 * OWN acceptance suite red — observed: `t3-root-checks.acceptance.test.ts > gco-doctor —
 * PASSES once placeholders are replaced` failed with `catalogs.mobile pins expo, but no
 * workflow schedules the adoptable-SDK notifier`, on a scaffold that had done nothing
 * wrong.
 *
 * That ordering constraint is now discharged: `templates/.github/workflows/common/
 * expo-adoptable.yml.eta` ships in this same change, gated on a mobile component by
 * `shouldRenderCommonWorkflow`, so every scaffold that pins `expo` in a named catalog is
 * born with the scheduled caller this rule requires.
 *
 * The `it()` in `tests/expo-notifier.unit.test.ts` that asserted the deliberate ABSENCE
 * was inverted in the same change. A test asserting the absence of something that is now
 * present is not a stale test, it is a failing one — and leaving it to be discovered by
 * the runner is how a deferral outlives its reason.
 */
export const rules: Rule[] = [
  scaffoldRule,
  assetsRule,
  seoRule,
  dbStructureRule,
  i18nRule,
  projectProfileRule,
  expoNotifierRule,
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
