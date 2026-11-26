import type { Rule, RuleResult } from '../types.js';
import { bundleInputGate } from './i18n-bundle-inputs.js';
import { isNewShape, toolPreflight } from './i18n-cli.js';
import { pseudoWiring } from './i18n-pseudo-wiring.js';

/**
 * What `gco-i18n preflight` reports for an `i18n` block without `maxTier`, or no block at all, worded as the tool words
 * it, so the doctor fails such a product whether or not the tool is installed.
 */
const NO_MAX_TIER: RuleResult = {
  resource: 'project',
  file: '.gco.spec.json',
  message: 'i18n: has no maxTier block; gco-i18n reads the registry shape, not a locales list.',
  action: 'replace i18n with { "defaultLocale": "en", "maxTier": <0-3> } (portfolio/rules/i18n.md).',
};

/**
 * i18n — the `.gco.spec.json` `i18n` block is the i18n tool's: the rule runs its preflight, and adds the bundle-input
 * gate in each Worker build and the pseudo-locale sweep and scans being wired. Neither asks anything of a Worker without
 * `"i18n": true` (`carriesI18n`).
 */
export const i18nRule: Rule = {
  name: 'i18n',
  async run(projectRoot, manifest) {
    if (!isNewShape(manifest.spec.i18n)) return [NO_MAX_TIER];
    const { components } = manifest.spec;
    return [
      ...toolPreflight(projectRoot),
      ...(await bundleInputGate(projectRoot, components)),
      ...(await pseudoWiring(projectRoot, components)),
    ];
  },
};
