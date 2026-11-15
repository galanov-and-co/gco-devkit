import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `@galanov-and-co/issues` must reach GitHub Packages before any repository can pin it:
 * release-please cuts the release on push to `main`, and `devkit-release.yml` publishes
 * only a path release-please has registered. An unregistered package merges green and is
 * never published, so its registration is asserted rather than assumed. Modelled on
 * `tools/media-lab/tests/release-please.unit.test.ts`, which asserts the opposite.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const PACKAGE_PATH = 'packages/issues';
const CONFIG = path.join(REPO_ROOT, '.github', 'release-please-config.json');
const MANIFEST = path.join(REPO_ROOT, '.release-please-manifest.json');
const PACKAGE_JSON = path.join(REPO_ROOT, PACKAGE_PATH, 'package.json');

function readJson(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error(`${file} is not an object`);
  return parsed as Record<string, unknown>;
}

describe('release-please registration of packages/issues', () => {
  /**
   * `release-as` pinned the FIRST release to `1.0.0`, and nothing else did. release-please
   * (17.x, `strategies/base.ts` `buildNewVersion`) takes the configured `release-as` first,
   * then the newest `Release-As:` footer among the path's commits, then a bump of the latest
   * release, and only then `1.0.0`. A never-released path scans back through history, and an
   * empty commit is attributed to every path — so becd898's `Release-As: 2.0.1` made
   * `packages/i18n` (seeded `0.0.0`) release as 2.0.1. No manifest seed avoids that.
   *
   * The pin was removed after `issues-v1.0.0` shipped (gco-devkit#384): left in place, it would
   * force every later release of this path to `1.0.0` too. Do not re-add it.
   */
  it('registers the package in release-please-config.json as a node release named issues, with no release-as pin', () => {
    const packages = readJson(CONFIG)['packages'] as Record<string, unknown> | undefined;
    expect(packages).toBeTypeOf('object');
    expect(packages?.[PACKAGE_PATH]).toEqual({
      'release-type': 'node',
      component: 'issues',
      'changelog-path': 'CHANGELOG.md',
      'exclude-paths': ['packages/issues/tests'],
    });
  });

  /**
   * The two must agree, or release-please bumps from a version the package does not declare.
   * Neither is asserted against a literal: a release moves both, and a literal would make every
   * release pull request red (it made `issues-v1.1.0` red on 2026-09-15). `0.0.0` is excluded
   * because that is the unseeded value the `release-as` pin existed to avoid.
   */
  it('seeds the manifest at the version package.json declares', () => {
    const manifest = readJson(MANIFEST);
    const declared = readJson(PACKAGE_JSON)['version'];
    expect(declared).toMatch(/^\d+\.\d+\.\d+$/);
    expect(declared).not.toBe('0.0.0');
    expect(manifest[PACKAGE_PATH]).toBe(declared);
  });

  it('is publishable: not private, restricted to GitHub Packages, shipping the issues binary', () => {
    const pkg = readJson(PACKAGE_JSON);
    expect(pkg['name']).toBe('@galanov-and-co/issues');
    expect(pkg['private']).toBeUndefined();
    expect(pkg['publishConfig']).toEqual({
      registry: 'https://npm.pkg.github.com',
      access: 'restricted',
    });
    expect(pkg['bin']).toEqual({ issues: './dist/cli.js' });
    expect(pkg['files']).toEqual([
      'dist',
      'issue-schema.yaml',
      'issue-schema.schema.json',
      'README.md',
    ]);
  });
});
