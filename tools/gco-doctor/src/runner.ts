import type { Rule, RuleResult } from './types.js';
import type { ProjectManifest } from './manifest.js';
import { scaffoldRule } from './rules/scaffold.js';
import { assetsRule } from './rules/assets.js';
import { seoRule } from './rules/seo.js';
import { dbStructureRule } from './rules/db-structure.js';
import { i18nRule } from './rules/i18n.js';
import { projectProfileRule } from './rules/project-profile.js';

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
