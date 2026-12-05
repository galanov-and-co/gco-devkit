/**
 * A `deps:` commit releases a patch of every package whose shipped files it changes
 * (portfolio/how-to/releases.md, Conventional Commits for Version Bumps; Shared Packages §2).
 *
 * release-please 17's default changelog sections have no `deps` type, so without its own
 * `changelog-sections` gco-devkit's config dropped every `deps:` commit as "no user facing commits":
 * gco-devkit#1672 moved packages/i18n onto intl-datetimeformat 8.2.2 and released nothing
 * (gco-portfolio#183). Scaffolded products already list `deps` (create-gco-app's `create.ts`).
 *
 * The other sections are release-please's defaults, so no other type starts or stops releasing.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const CONFIG = path.join(DEVKIT_ROOT, '.github/release-please-config.json');

describe("gco-devkit's release-please changelog sections", () => {
  it("are release-please's defaults with deps added as a visible Dependencies section", () => {
    const config = JSON.parse(readFileSync(CONFIG, 'utf8')) as Record<string, unknown>;
    expect(config['changelog-sections']).toEqual([
      { type: 'feat', section: 'Features' },
      { type: 'fix', section: 'Bug Fixes' },
      { type: 'perf', section: 'Performance Improvements' },
      { type: 'deps', section: 'Dependencies' },
      { type: 'revert', section: 'Reverts' },
      { type: 'chore', section: 'Miscellaneous Chores', hidden: true },
      { type: 'docs', section: 'Documentation', hidden: true },
      { type: 'style', section: 'Styles', hidden: true },
      { type: 'refactor', section: 'Code Refactoring', hidden: true },
      { type: 'test', section: 'Tests', hidden: true },
      { type: 'build', section: 'Build System', hidden: true },
      { type: 'ci', section: 'Continuous Integration', hidden: true },
    ]);
  });
});
