/**
 * release-please counts a `fix:` or `feat:` commit toward every package whose path it touches. A
 * commit that changed only a folder the package does not ship (create-gco-app's `acceptance/`, as in
 * gco-devkit#1243) cut an empty patch release with a misleading changelog line
 * (gco-portfolio#183).
 *
 * Each package's `exclude-paths` closes that. release-please 17.6.0 (bundled by
 * release-please-action v5.0.0) drops a commit from a package when every file it changes inside that
 * package sits under an excluded path. The paths are repo-relative and match as folder prefixes only.
 * A commit touching `src/` and `tests/` together still releases, and so does a commit touching only
 * a test colocated in a shipped or built folder (`src/**\/*.test.ts`): no folder prefix can exclude it.
 * A commit with no file in the package is dropped too, so a `Release-As:` footer must ride a commit
 * that changes a non-excluded file of the package (portfolio/how-to/releases.md).
 *
 * What this guarantees, per released package with a `files` list:
 * - every excluded path is an existing folder inside the package, nothing under it ships, and it
 *   neither is, contains nor sits under a build input (unless a `files` negation strictly inside the
 *   input, such as `!src/__tests__`, covers it);
 * - every top-level folder (tracked or untracked, not gitignored) that `files` does not ship is
 *   excluded, unless it is a build input;
 * - every folder `files` negates (`!src/__tests__`) is excluded.
 * A new unshipped folder of any name therefore fails here until it is excluded or declared a build
 * input. A folder that ships is never demanded, and a build input is never excluded.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const CONFIG = '.github/release-please-config.json';

/**
 * Unshipped top-level folders, beyond `src`, whose changes alter what ships without touching any
 * shipped or built file — so a commit touching only them must still release. `src` is a build
 * input of every released package — shipped as is, or built into `dist`, `lib` or any other output —
 * unless the package is listed in SRC_IS_NOT_A_BUILD_INPUT.
 *
 * Empty today. A generator whose output is checked into `src` and held by a drift test in CI is not
 * one: a change that alters the output must also change `src`, which releases. That is why i18n's
 * `scripts/` and `registry/` (drift test: test/registry/registry.integration.test.ts) and
 * agent-codex's `scripts/` (tests/integration/codex-protocol.integration.test.ts) are excluded, as
 * is i18n's `probe-engines/`, which only pins the engines the probe and engine tests run on.
 */
const BUILD_INPUTS: Record<string, string[]> = {};

/** Released packages whose `src` feeds nothing that ships. Empty today. */
const SRC_IS_NOT_A_BUILD_INPUT: string[] = [];

const buildInputsOf = (packagePath: string): string[] =>
  [
    ...(SRC_IS_NOT_A_BUILD_INPUT.includes(packagePath) ? [] : ['src']),
    ...(BUILD_INPUTS[packagePath] ?? []),
  ].map((name) => `${packagePath}/${name}`);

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

/** The package's `files`, split into shipped and negated repo-relative paths; undefined when it has none. */
const filesOf = (packagePath: string): { shipped: string[]; negated: string[] } | undefined => {
  const manifest = path.join(DEVKIT_ROOT, packagePath, 'package.json');
  if (!existsSync(manifest)) return undefined;
  const files = (JSON.parse(readFileSync(manifest, 'utf8')) as { files?: unknown }).files;
  if (!Array.isArray(files)) return undefined;
  const toRepo = (entry: string): string => path.posix.join(packagePath, entry.replace(/\/+$/, ''));
  const entries = files as string[];
  return {
    shipped: entries.filter((entry) => !entry.startsWith('!')).map(toRepo),
    negated: entries
      .filter((entry) => entry.startsWith('!'))
      .map((entry) => toRepo(entry.slice(1))),
  };
};

const within = (child: string, parent: string): boolean =>
  child === parent || child.startsWith(`${parent}/`);

/** Shipped files under `folder`: a shipped entry covering it or inside it, unless a negation removes that part. */
const shippedUnder = (
  folder: string,
  files: { shipped: string[]; negated: string[] },
): string[] => {
  const negated = (p: string): boolean => files.negated.some((n) => within(p, n));
  return files.shipped.filter((entry) =>
    within(folder, entry) ? !negated(folder) : within(entry, folder) && !negated(entry),
  );
};

/** Top-level folders git sees in the package: tracked, plus untracked ones not gitignored. */
const topLevelFoldersOf = (packagePath: string): string[] => {
  const listed = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', packagePath],
    {
      cwd: DEVKIT_ROOT,
      encoding: 'utf8',
    },
  );
  const folders = listed
    .split('\n')
    .filter((file) => file.startsWith(`${packagePath}/`))
    .map((file) => file.slice(packagePath.length + 1))
    .filter((rest) => rest.includes('/'))
    .map((rest) => `${packagePath}/${rest.split('/')[0]}`);
  return [...new Set(folders)].sort();
};

const withFiles = Object.keys(packages).filter((packagePath) => filesOf(packagePath) !== undefined);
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

  it.each(withExcludes)('%s: nothing under an excluded path ships', (packagePath) => {
    const files = filesOf(packagePath);
    expect(
      files,
      `${packagePath}/package.json declares no files, so everything in it ships`,
    ).toBeDefined();
    for (const excluded of excludePathsOf(packagePath)) {
      expect(
        shippedUnder(excluded, files ?? { shipped: [], negated: [] }),
        `${excluded} ships`,
      ).toEqual([]);
    }
  });

  it.each(withExcludes)(
    '%s: no excluded path is, contains or sits under a build input',
    (packagePath) => {
      const files = filesOf(packagePath) ?? { shipped: [], negated: [] };
      const buildInputs = buildInputsOf(packagePath);
      for (const excluded of excludePathsOf(packagePath)) {
        // A negation strictly inside a build input (`!src/__tests__`) unlocks excluding that part;
        // a negation of the whole input (`!src`) unlocks nothing.
        const clashing = buildInputs.filter(
          (input) =>
            (within(excluded, input) || within(input, excluded)) &&
            !files.negated.some(
              (negation) =>
                negation !== input && within(negation, input) && within(excluded, negation),
            ),
        );
        expect(
          clashing,
          `${excluded} overlaps a build input: a commit changing only that input would no longer release`,
        ).toEqual([]);
      }
    },
  );

  it.each(withFiles)(
    '%s: every unshipped top-level folder is excluded or a declared build input',
    (packagePath) => {
      const files = filesOf(packagePath) ?? { shipped: [], negated: [] };
      const excluded = excludePathsOf(packagePath);
      const buildInputs = buildInputsOf(packagePath);
      const unshipped = topLevelFoldersOf(packagePath).filter(
        (folder) => shippedUnder(folder, files).length === 0,
      );
      const undecided = unshipped.filter(
        (folder) => !excluded.includes(folder) && !buildInputs.includes(folder),
      );
      expect(
        undecided,
        'exclude each folder, or add it to BUILD_INPUTS if changing it alone changes what ships;' +
          ' an untracked folder of local output: delete or gitignore it',
      ).toEqual([]);
    },
  );

  it.each(withFiles)('%s: every folder files negates is excluded', (packagePath) => {
    const files = filesOf(packagePath) ?? { shipped: [], negated: [] };
    const excluded = excludePathsOf(packagePath);
    const negatedFolders = files.negated.filter(isDir);
    expect(negatedFolders.filter((folder) => !excluded.includes(folder))).toEqual([]);
  });
});
