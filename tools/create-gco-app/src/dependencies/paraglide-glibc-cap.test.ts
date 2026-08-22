/**
 * The `@inlang/paraglide-js` cap, and the three other places that have to agree
 * with it (gco-devkit#313).
 *
 * WHAT IS CAPPED AND WHY. `@inlang/paraglide-js@2.24.0` moves `@inlang/sdk` from
 * `^2.10` to `^3`, and `@inlang/sdk@3` replaces the WASM/JS backend with
 * `@lix-js/sdk@0.12` — a NATIVE ADDON. Its linux binaries are published and
 * install correctly on arm64 and x64 alike, so this is neither an architecture
 * question nor a missing-binary one: they require up to `GLIBC_2.39` and fail to
 * `dlopen` on anything older. glibc 2.39 first ships in Ubuntu 24.04 / Debian
 * trixie; the CI fleet's runner image is `node:26.5.0-bookworm-slim` (Debian 12,
 * glibc 2.36), as is any developer on Debian 12 or Ubuntu 22.04. A generated
 * project on 2.24.x therefore cannot finish `pnpm install` at all — it dies in
 * the frontend's `prepare` step, reported by lix as a missing optional native
 * binary package rather than as the glibc floor it is.
 *
 * WHY A GUARD AND NOT A COMMENT. The cap is one character of YAML holding up a
 * job that takes ten minutes to fail and names the wrong cause when it does.
 * Three separate files have to stay in step or the cap is silently undone: the
 * catalog entry, devkit's `renovate.json` (or Renovate re-proposes 2.24.x for the
 * template within a week) and `templates/root/renovate.json` (or it does the same
 * inside every already-scaffolded project). This asserts all four sites, so
 * removing any one of them fails here instead of turning `Build & Test` red days
 * later.
 *
 * THIS TEST IS PART OF THE RETIREMENT. When the cap lifts — `@lix-js/sdk` ships
 * linux binaries built against an older glibc, or the runner image and the
 * documented developer floor both reach glibc >= 2.39 — delete this file in the
 * same change as the other three sites. It is deliberately noisy about that: a
 * lifted cap with this file still present fails, which is the reminder.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';

import { getDependencySources } from './sources.js';

/** Absolute path of `tools/create-gco-app`. */
const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
/** Absolute path of the devkit repo root. */
const DEVKIT_ROOT = path.resolve(PACKAGE_ROOT, '../..');

/** The first version whose transitive `@lix-js/sdk` carries the GLIBC_2.39 floor. */
const FIRST_CAPPED_VERSION = '2.24.0';

/** What both Renovate rules must carry, verbatim. */
const ALLOWED_VERSIONS = `<${FIRST_CAPPED_VERSION}`;

const PACKAGE = '@inlang/paraglide-js';

async function readRenovateRules(file: string): Promise<Record<string, unknown>[]> {
  const parsed: unknown = JSON.parse(await readFile(file, 'utf-8'));
  const rules = (parsed as { packageRules?: unknown }).packageRules;
  if (!Array.isArray(rules)) {
    throw new Error(`${file} declares no packageRules array — the cap cannot be held.`);
  }
  return rules as Record<string, unknown>[];
}

/** Does this rule cap `@inlang/paraglide-js` below the native-addon line? */
function capsParaglide(rule: Record<string, unknown>): boolean {
  const names = rule['matchPackageNames'];
  return (
    Array.isArray(names) &&
    names.includes(PACKAGE) &&
    rule['allowedVersions'] === ALLOWED_VERSIONS
  );
}

describe(`${PACKAGE} is held below the glibc-2.39 lix line`, () => {
  it('the default catalog does not admit 2.24.0 or newer', async () => {
    const { catalog } = await getDependencySources();
    const spec = catalog[PACKAGE];

    expect(spec, `${PACKAGE} is missing from the default catalog`).toBeDefined();
    // A caret on 2.22/2.23 admits 2.24 — that is exactly how this shipped. Only
    // a range that cannot reach the 2.24 line will do, and `~` is the one that
    // keeps the "floor, never an exact pin" property the maturity gate needs:
    // an exact pin younger than 7 days hard-fails with
    // ERR_PNPM_NO_MATURE_MATCHING_VERSION, a tilde range falls back instead.
    expect(spec).toMatch(/^~2\.23\./);
  });

  it("devkit's own renovate.json holds the cap on the catalog source", async () => {
    const rules = await readRenovateRules(path.join(DEVKIT_ROOT, 'renovate.json'));
    const held = rules.filter(capsParaglide);

    expect(
      held,
      `renovate.json must carry a rule with matchPackageNames ["${PACKAGE}"] and ` +
        `allowedVersions "${ALLOWED_VERSIONS}"; without it Renovate re-proposes ` +
        `${FIRST_CAPPED_VERSION} for the template catalog and the cap is undone.`,
    ).toHaveLength(1);

    // Scoped to the catalog source: an unscoped cap in this repo would also
    // silence the package everywhere else it is ever added.
    expect(held[0]?.['matchFileNames']).toEqual([
      'tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml',
    ]);
  });

  it('the scaffolded project ships the same cap', async () => {
    const rules = await readRenovateRules(
      path.join(PACKAGE_ROOT, 'templates/root/renovate.json'),
    );

    expect(
      rules.filter(capsParaglide),
      `templates/root/renovate.json must carry the cap too: a project scaffolded ` +
        `before it lifts inherits the shared preset, whose non-major group would ` +
        `bump the catalog entry to ${FIRST_CAPPED_VERSION} inside its own repo.`,
    ).toHaveLength(1);
  });
});
