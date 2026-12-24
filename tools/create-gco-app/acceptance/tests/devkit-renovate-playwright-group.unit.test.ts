/**
 * UNIT — the shared Renovate preset keeps the browser-coupled Playwright keys out of
 * "non-major dependencies" (gco-devkit#1058).
 *
 * Visual regression tests run the project's Playwright against the browsers baked
 * into the `vrt-runner` image, so `@playwright/test` and `playwright-core` move with
 * a release of that image that carries their browser revisions. Inside the npm
 * non-major group, a Playwright minor that outran a baked image took the whole group
 * PR red (nightale#27, gco-iam#203). The preset therefore routes the two keys into a group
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

type PackageRule = Record<string, unknown> & {
  matchManagers?: string[];
  matchPackageNames?: string[];
  groupName?: string;
  groupSlug?: string;
};

const COUPLED = ['@playwright/test', 'playwright-core'];
const NPM_GROUP = 'non-major dependencies';

const preset = JSON.parse(readFileSync(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf-8')) as {
  packageRules: PackageRule[];
};
const rules = preset.packageRules;
const own = rules.findIndex(
  (r) => COUPLED.every((name) => r.matchPackageNames?.includes(name) === true) && r.groupName !== undefined,
);
const setsGroup = (r: PackageRule): boolean => r.groupName !== undefined || r.groupSlug !== undefined;

describe('shared Renovate preset: Playwright group', () => {
  it('groups both browser-coupled keys on their own, after the npm non-major rule it must override', () => {
    const npmGroup = rules.findIndex((r) => r.groupName === NPM_GROUP);
    expect(npmGroup, "the preset's npm group rule").toBeGreaterThanOrEqual(0);
    expect(own, 'no preset rule groups @playwright/test and playwright-core together').toBeGreaterThan(npmGroup);
  });

  it('has exactly this shape, so no added matcher can narrow which Playwright updates leave the npm group', () => {
    // Every key but `description`. A `matchUpdateTypes`, `matchDepTypes`, `matchFileNames`,
    // `matchCurrentVersion` or any other key added here would let some Playwright update
    // fall back into the npm group.
    const { description, ...shape } = rules[own] ?? {};
    expect(typeof description, 'the rule states why it exists').toBe('string');
    expect(shape).toStrictEqual({
      matchManagers: ['npm'],
      matchPackageNames: COUPLED,
      groupName: 'playwright',
      groupSlug: 'playwright',
      // A person merges it once a vrt-runner release carries the browsers: only the non-major group automerges.
      automerge: false,
      // Longer than the 7 days vrt-runner's own base image waits, so its PR opens first.
      minimumReleaseAge: '10 days',
    });
  });

  it('no later rule that sets a group can match an npm dependency', () => {
    // Later rules win. A later group-assigning rule is sound only when its `matchManagers`
    // is a non-empty list of literal manager names without `npm`: Renovate requires every
    // matcher of a rule to match, so such a rule cannot reach the Playwright keys whatever
    // else it matches on. A rule with no `matchManagers`, or a negated or pattern entry,
    // could regroup them through a glob, a regex, a dep type or a source URL.
    expect(own).toBeGreaterThanOrEqual(0);
    const unsound = rules
      .slice(own + 1)
      .filter(setsGroup)
      .filter(
        (r) =>
          !Array.isArray(r.matchManagers) ||
          r.matchManagers.length === 0 ||
          r.matchManagers.some((m) => m === 'npm' || !/^[a-z0-9-]+$/.test(m)),
      );
    expect(unsound.map((r) => r.groupName ?? r.groupSlug)).toEqual([]);
  });
});
