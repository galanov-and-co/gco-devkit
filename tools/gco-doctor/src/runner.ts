import type { Rule, RuleResult } from './types.js';
import type { ProjectManifest } from './manifest.js';
import { scaffoldRule } from './rules/scaffold.js';
import { assetsRule } from './rules/assets.js';
import { seoRule } from './rules/seo.js';
import { dbStructureRule } from './rules/db-structure.js';
import { i18nRule } from './rules/i18n.js';
import { projectProfileRule } from './rules/project-profile.js';

/**
 * `expo-notifier` (H1) is AUTHORED AND FULLY TESTED but deliberately NOT REGISTERED yet
 * — see `src/rules/expo-notifier.ts` and `tests/expo-notifier.unit.test.ts`.
 *
 * IT CANNOT BE REGISTERED BEFORE THE SCHEDULED CALLER IT REQUIRES CAN EXIST. The rule
 * errors on any repository whose workspace declares a named catalog pinning `expo` and
 * that carries no `schedule:`-triggered caller of `gco-mobile-expo-adoptable.yml`. Every
 * scaffold `create-gco-app` emits with a mobile component is in exactly that state until
 * the caller template ships, so registering it here turns devkit's OWN acceptance suite
 * red — observed: `t3-root-checks.acceptance.test.ts > gco-doctor — PASSES once
 * placeholders are replaced` fails with `catalogs.mobile pins expo, but no workflow
 * schedules the adoptable-SDK notifier`, on a scaffold that has done nothing wrong.
 *
 * This is not a weakened gate; it is an ORDERING constraint, and it costs nothing:
 * gco-doctor reaches consumers only through a release, and the plan already schedules
 * H1's release for the batch that lands AFTER the caller template. Flip this on in the
 * same change that emits the caller.
 *
 *   registration lands with: the `expo-adoptable.yml.eta` caller template + the
 *   `shouldRenderCommonWorkflow` mobile arm
 *
 * A rule that runs nowhere is the failure class this portfolio tracks, so this comment —
 * and the `it()` in `tests/expo-notifier.unit.test.ts` asserting the deliberate absence —
 * exist so the omission cannot rot silently.
 */

export const rules: Rule[] = [
  scaffoldRule,
  assetsRule,
  seoRule,
  dbStructureRule,
  i18nRule,
  projectProfileRule,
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
