/**
 * UNIT — the shared Renovate preset keeps the browser-coupled Playwright keys out of
 * "npm non-major dependencies" (gco-devkit#1058).
 *
 * `@playwright/test` and `playwright-core` can only move after the runner images
 * bake their browser revisions; `setup-browser-cache`'s `assert-baked-browsers`
 * refuses a job whose Playwright is ahead of the image. Inside the npm non-major
 * group, a Playwright minor that outran the images took the whole group PR red
 * (nightale#27, gco-iam#203). The preset therefore routes the two keys into a group
 * of their own.
 *
 * WHAT THIS READS, AND WHAT IT DOES NOT. Renovate applies packageRules in order and
 * a later rule wins, so the rule must sit after the npm group rule and nothing later
 * may regroup the keys. This test asserts that shape in the file. It does not run
 * Renovate's matcher: the routing itself was measured with
 * `renovate --platform=local --dry-run=lookup` on a copy of nightale's catalog when
 * the rule was added.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and generates no scaffold, so it runs
 * under the DEFAULT config and gates every PR, like the sibling `devkit-*` files.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface PackageRule {
  matchManagers?: string[];
  matchPackageNames?: string[];
  matchUpdateTypes?: string[];
  groupName?: string;
  groupSlug?: string;
  enabled?: boolean;
}

const COUPLED = ['@playwright/test', 'playwright-core'];
const NPM_GROUP = 'npm non-major dependencies';

const preset = JSON.parse(readFileSync(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf-8')) as {
  packageRules: PackageRule[];
};
const rules = preset.packageRules;

describe('shared Renovate preset: Playwright group', () => {
  it('groups both browser-coupled keys on their own, after the npm non-major rule it must override', () => {
    const npmGroup = rules.findIndex((r) => r.groupName === NPM_GROUP);
    const own = rules.findIndex(
      (r) => COUPLED.every((name) => r.matchPackageNames?.includes(name) === true) && r.groupName !== undefined,
    );
    expect(npmGroup, "the preset's npm group rule").toBeGreaterThanOrEqual(0);
    expect(own, 'no preset rule groups @playwright/test and playwright-core together').toBeGreaterThan(npmGroup);
    expect(rules[own]).toMatchObject({ matchManagers: ['npm'], matchPackageNames: COUPLED });
    expect(rules[own]!.groupName).not.toBe(NPM_GROUP);
    // Any update type the npm group could take must leave it, so the rule may not narrow by type.
    expect(rules[own]!.matchUpdateTypes).toBeUndefined();
  });

  it('no later rule regroups either key', () => {
    const own = rules.findIndex((r) => COUPLED.every((name) => r.matchPackageNames?.includes(name) === true));
    const later = rules
      .slice(own + 1)
      .filter((r) => r.groupName !== undefined && COUPLED.some((name) => r.matchPackageNames?.includes(name) === true));
    expect(own).toBeGreaterThanOrEqual(0);
    expect(later).toEqual([]);
  });
});
