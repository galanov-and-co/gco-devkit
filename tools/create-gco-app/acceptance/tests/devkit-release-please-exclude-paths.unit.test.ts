/**
 * release-please counts a `fix:` or `feat:` commit toward every package whose path it touches. A
 * commit that changes only a package's tests therefore cut an empty patch release with a misleading
 * changelog line: the tests are not in the package's `files`, so the published tarball was identical.
 * Two pull requests had to be retitled by hand to dodge it (gco-devkit#1243, #1248;
 * gco-portfolio#183).
 *
 * Each package's `exclude-paths` closes that. release-please 17.6.0 (bundled by
 * release-please-action v5.0.0) drops a commit from a package only when EVERY file it changes inside
 * that package sits under an excluded path, and the paths are repo-relative. A commit touching
 * `src/` and `tests/` together still releases.
 *
 * This asserts the list both ways: every excluded path exists and ships nothing, and every
 * test-only top-level folder of a released package is excluded, so a new package or folder cannot
 * silently reopen the gap.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const CONFIG = '.github/release-please-config.json';

/** Top-level package folders that hold only tests, fixtures, benchmarks or drills — never shipped. */
const TEST_ONLY_DIR_NAMES = [
  'acceptance',
  'bench',
  'drill',
  'parity',
  'test',
  'test-fixtures',
  'tests',
];

interface PackageEntry {
  'exclude-paths'?: unknown;
}

const packages = (
  JSON.parse(readFileSync(path.join(DEVKIT_ROOT, CONFIG), 'utf8')) as {
    packages: Record<string, PackageEntry>;
  }
).packages;

const isDir = (repoPath: string): boolean => {
  const absolute = path.join(DEVKIT_ROOT, repoPath);
  return existsSync(absolute) && statSync(absolute).isDirectory();
};

const excludePathsOf = (packagePath: string): string[] => {
  const value = packages[packagePath]?.['exclude-paths'];
  return Array.isArray(value) ? (value as string[]) : [];
};

/** The package's `files`, as repo-relative paths; negations (`!src/__tests__`) ship nothing and are dropped. */
const shippedPathsOf = (packagePath: string): string[] | undefined => {
  const manifest = path.join(DEVKIT_ROOT, packagePath, 'package.json');
  if (!existsSync(manifest)) return undefined;
  const files = (JSON.parse(readFileSync(manifest, 'utf8')) as { files?: unknown }).files;
  if (!Array.isArray(files)) return undefined;
  return (files as string[])
    .filter((entry) => !entry.startsWith('!'))
    .map((entry) => path.posix.join(packagePath, entry.replace(/\/+$/, '')));
};

const overlaps = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

const withExcludes = Object.keys(packages).filter(
  (packagePath) => excludePathsOf(packagePath).length > 0,
);

describe(`${CONFIG} exclude-paths`, () => {
  it('is set on at least the create-gco-app acceptance suite (guards the checks below against a vacuous pass)', () => {
    expect(excludePathsOf('tools/create-gco-app')).toContain('tools/create-gco-app/acceptance');
  });

  it.each(withExcludes)(
    '%s: each excluded path is an existing folder inside the package',
    (packagePath) => {
      for (const excluded of excludePathsOf(packagePath)) {
        expect(
          excluded.startsWith(`${packagePath}/`),
          `${excluded} must be repo-relative, under ${packagePath}/`,
        ).toBe(true);
        expect(isDir(excluded), `${excluded} is not a folder on disk`).toBe(true);
      }
    },
  );

  it.each(withExcludes)('%s: no excluded path ships in the package files', (packagePath) => {
    const shipped = shippedPathsOf(packagePath);
    expect(
      shipped,
      `${packagePath}/package.json declares no files, so everything in it ships`,
    ).toBeDefined();
    for (const excluded of excludePathsOf(packagePath)) {
      const overlapping = (shipped ?? []).filter((entry) => overlaps(entry, excluded));
      expect(overlapping, `${excluded} overlaps shipped files`).toEqual([]);
    }
  });

  it.each(Object.keys(packages))(
    '%s: every test-only top-level folder is excluded',
    (packagePath) => {
      const testOnly = TEST_ONLY_DIR_NAMES.map((name) => `${packagePath}/${name}`).filter(isDir);
      const excluded = excludePathsOf(packagePath);
      expect(testOnly.filter((folder) => !excluded.includes(folder))).toEqual([]);
    },
  );
});
