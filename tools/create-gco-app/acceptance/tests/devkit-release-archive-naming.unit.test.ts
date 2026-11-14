/**
 * UNIT — the release archive filename is built from a FILESYSTEM-SAFE
 * package-name stem at every site that reconstructs it.
 *
 * WHY THIS FILE EXISTS. `create-release-archives` interpolated the raw
 * `package.json` `.name` into the tarball filename (`<name>-<version>.tar.gz`).
 * A scoped name like `@packages/iam` yields `@packages/iam-1.0.0.tar.gz` — a path
 * with a `/` that `tar -czf` cannot write, and an `@` no downstream consumer
 * would reconstruct consistently. The fix sanitizes the stem (drop a leading `@`,
 * turn each `/` into `-`, so `@packages/iam` → `packages-iam`) and EVERY site that
 * rebuilds the filename must apply the identical transform, or the checksum /
 * download / extract looks for the wrong path.
 *
 * WHY `.unit.test.ts`. Every assertion reads `DEVKIT_ROOT` or runs a bash
 * one-liner; nothing here generates, installs or reads a scaffold, so nothing
 * here tests the scaffolder. As a `structure-…acceptance.test.ts` it ran only when
 * someone invoked the acceptance suite by hand, and no CI workflow does. Under
 * the default config it gates every PR, at a cost too small to measure.
 * `harness/devkit-root.js` is imported DIRECTLY rather than through
 * `harness/index.js`, which would pull `capabilities`, `shared-scaffolds` and
 * `live-stack` into a run that declares no `GCO_ACCEPTANCE_CAPS`.
 *
 * This guard reads the devkit actions + reusables straight from `DEVKIT_ROOT`
 * (no scaffold generation — a few ms of I/O) and asserts, for every archive-name
 * site: (1) the raw `$PACKAGE_NAME-…​.tar.gz` construction is GONE, and (2) the
 * sanitizing expansion is present. Per `devkit/how-to/update-acceptance-suite.md`,
 * a positive without a negative is the vacuous-pass shape this suite exists to
 * catch, so the detector is exercised against the pre-fix construction too, and
 * the sanitizer itself is proven by RUNNING the exact bash expansion.
 */

import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

/**
 * Every devkit file that rebuilds the release archive filename. If a new site is
 * added and forgets the sanitizer, add it here — this list is the "fix every site
 * together" contract.
 */
const ARCHIVE_NAME_SITES = [
  '.github/actions/create-release-archives/action.yml',
  '.github/actions/upload-release-assets/action.yml',
  '.github/actions/verify-artifact-integrity/action.yml',
  '.github/workflows/gco-release-deploy-staging.yml',
  '.github/workflows/gco-workers-deploy.yml',
  '.github/workflows/gco-frontend-deploy-staging.yml',
  '.github/workflows/gco-frontend-deploy-production.yml',
] as const;

/** The pre-fix bug: the raw `.name` interpolated straight into a `.tar.gz` name. */
const RAW_ARCHIVE_NAME_RE = /\$\{?PACKAGE_NAME\}?-[^"'\s]*\.tar\.gz/;

/** The sanitizing expansion the fix requires — strip a leading `@`. */
const SANITIZER = '${PACKAGE_NAME#@}';

async function readDevkit(rel: string): Promise<string> {
  return readFile(path.join(DEVKIT_ROOT, rel), 'utf-8');
}

/** Run the exact bash sanitizer the actions use, on one input. */
function bashSanitize(name: string): string {
  return execFileSync(
    'bash',
    [
      '-c',
      'SAFE_NAME="${1#@}"; SAFE_NAME="${SAFE_NAME//\\//-}"; printf %s "$SAFE_NAME"',
      'bash',
      name,
    ],
    { encoding: 'utf-8' },
  );
}

describe('devkit CI — the release archive name is filesystem-safe at every site', () => {
  it('no site interpolates the raw scoped package name into a .tar.gz filename', async () => {
    for (const site of ARCHIVE_NAME_SITES) {
      const text = await readDevkit(site);
      const offending = text
        .split('\n')
        .filter((l) => RAW_ARCHIVE_NAME_RE.test(l));
      expect(
        offending,
        `${site} builds a .tar.gz name from the RAW package name — a scoped name ` +
          `(@scope/pkg) would produce a path with '/' that tar cannot write`,
      ).toEqual([]);
    }
  });

  it('every archive-name site applies the sanitizing expansion', async () => {
    for (const site of ARCHIVE_NAME_SITES) {
      const text = await readDevkit(site);
      expect(
        text.includes(SANITIZER),
        `${site} rebuilds the archive filename but never sanitizes the name ` +
          `(missing \`${SANITIZER}\`)`,
      ).toBe(true);
    }
  });

  it('the bash sanitizer maps a scoped name to a filesystem-safe stem', () => {
    // The exact transform the actions run — proven, not replicated.
    expect(bashSanitize('@packages/iam')).toBe('packages-iam');
    // Multi-segment scope collapses every '/'.
    expect(bashSanitize('@my-scope/group/pkg')).toBe('my-scope-group-pkg');
    // A plain (unscoped) name is a NO-OP — existing releases keep their filenames.
    expect(bashSanitize('iam-api')).toBe('iam-api');
    expect(bashSanitize('frontend-template')).toBe('frontend-template');
  });

  it('negative — the detector rejects the PRE-FIX construction (guard is not vacuous)', () => {
    // The versioned and the `-latest` forms the bug shipped in.
    expect(RAW_ARCHIVE_NAME_RE.test('VERSIONED="$PACKAGE_NAME-$VERSION.tar.gz"')).toBe(true);
    expect(RAW_ARCHIVE_NAME_RE.test('A="${PACKAGE_NAME}-${VERSION}.tar.gz"')).toBe(true);
    expect(RAW_ARCHIVE_NAME_RE.test('L="$PACKAGE_NAME-latest.tar.gz"')).toBe(true);
    // …and it does NOT flag the fixed construction or the sanitizer line itself.
    expect(RAW_ARCHIVE_NAME_RE.test('A="$SAFE_NAME-$VERSION.tar.gz"')).toBe(false);
    expect(RAW_ARCHIVE_NAME_RE.test('SAFE_NAME="${PACKAGE_NAME#@}"')).toBe(false);
    // …nor the release-manifest field, which keeps the true (unsanitized) name.
    expect(RAW_ARCHIVE_NAME_RE.test('"package": "$PACKAGE_NAME",')).toBe(false);
  });
});
