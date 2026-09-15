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
  it('registers the package in release-please-config.json as a node release named issues', () => {
    const packages = readJson(CONFIG)['packages'] as Record<string, unknown> | undefined;
    expect(packages).toBeTypeOf('object');
    expect(packages?.[PACKAGE_PATH]).toEqual({
      'release-type': 'node',
      component: 'issues',
      'changelog-path': 'CHANGELOG.md',
    });
  });

  it('seeds the manifest at the version package.json declares', () => {
    const manifest = readJson(MANIFEST);
    const declared = readJson(PACKAGE_JSON)['version'];
    expect(manifest[PACKAGE_PATH]).toBe('1.0.0');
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
