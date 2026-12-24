import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `@galanov-and-co/agent-codex` must reach GitHub Packages before a host can install it beside the core:
 * release-please cuts the release on push to `main`, and `devkit-release.yml` publishes only a path release-please
 * has registered. An unregistered package merges green and is never published, so its registration is asserted
 * rather than assumed. Modelled on `packages/issues/tests/release-please.unit.test.ts`.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const PACKAGE_PATH = 'packages/agent-codex';
const CONFIG = path.join(REPO_ROOT, '.github', 'release-please-config.json');
const MANIFEST = path.join(REPO_ROOT, '.release-please-manifest.json');
const PACKAGE_JSON = path.join(REPO_ROOT, PACKAGE_PATH, 'package.json');

function readJson(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error(`${file} is not an object`);
  return parsed as Record<string, unknown>;
}

describe('release-please registration of packages/agent-codex', () => {
  /**
   * `release-as` pinned the FIRST release to `1.0.0`, and nothing else did. release-please (17.x,
   * `strategies/base.ts` `buildNewVersion`) takes the configured `release-as` first, then the newest `Release-As:`
   * footer among the path's commits, then a bump of the latest release, and only then `1.0.0`. A never-released
   * path scans back through history, other packages' commits included, so no manifest seed alone holds the first
   * version. A `Release-As:` footer was no substitute here: on a squash it applies to every path the commit touches,
   * the core and i18n-cli included.
   *
   * The pin was removed after `agent-codex-v1.0.0` shipped (gco-devkit#923): left in place, it would force every later
   * release of this path to `1.0.0` too. Do not re-add it.
   */
  it('registers the package in release-please-config.json as a node release named agent-codex, with no release-as pin', () => {
    const packages = readJson(CONFIG)['packages'] as Record<string, unknown> | undefined;
    expect(packages).toBeTypeOf('object');
    expect(packages?.[PACKAGE_PATH]).toEqual({
      'release-type': 'node',
      component: 'agent-codex',
      'changelog-path': 'CHANGELOG.md',
      'extra-files': ['src/version.ts'],
      'exclude-paths': ['packages/agent-codex/scripts', 'packages/agent-codex/tests'],
    });
  });

  /**
   * The two must agree, or release-please bumps from a version the package does not declare. Neither is asserted
   * against a literal: a release moves both, and a literal would make every release pull request red. `0.0.0` is
   * excluded because that is the unseeded value the `release-as` pin existed to avoid.
   */
  it('seeds the manifest at the version package.json declares', () => {
    const manifest = readJson(MANIFEST);
    const declared = readJson(PACKAGE_JSON)['version'];
    expect(declared).toMatch(/^\d+\.\d+\.\d+$/);
    expect(declared).not.toBe('0.0.0');
    expect(manifest[PACKAGE_PATH]).toBe(declared);
  });

  /** The version the harness states to the app-server (`clientInfo.version`) is the package's own, moved by a release. */
  it('states its own version in src/version.ts, on the line release-please rewrites', () => {
    const declared = readJson(PACKAGE_JSON)['version'] as string;
    const source = readFileSync(path.join(REPO_ROOT, PACKAGE_PATH, 'src', 'version.ts'), 'utf8');
    expect(source).toContain(`export const VERSION = '${declared}'; // x-release-please-version`);
  });

  it('is publishable: not private, restricted to GitHub Packages as the core is, shipping dist/, its README and its NOTICE', () => {
    const pkg = readJson(PACKAGE_JSON);
    const core = readJson(path.join(REPO_ROOT, 'packages', 'agent', 'package.json'));
    expect(pkg['name']).toBe('@galanov-and-co/agent-codex');
    expect(pkg['private']).toBeUndefined();
    expect(pkg['publishConfig']).toEqual({
      registry: 'https://npm.pkg.github.com',
      access: 'restricted',
    });
    expect(pkg['publishConfig']).toEqual(core['publishConfig']);
    expect(pkg['files']).toEqual(['dist', 'README.md', 'NOTICE']);
    expect(pkg['repository']).toEqual({
      type: 'git',
      url: 'git+https://github.com/galanov-and-co/gco-devkit.git',
      directory: PACKAGE_PATH,
    });
  });

  /** The vendor packages are the harness's own regular dependencies, pinned exactly, and the core a peer. */
  it('holds its vendor packages as exact dependencies and the core as a peer at workspace:^', () => {
    const pkg = readJson(PACKAGE_JSON);
    const dependencies = pkg['dependencies'] as Record<string, string>;
    expect(Object.keys(dependencies).sort()).toEqual(['@openai/codex']);
    for (const version of Object.values(dependencies)) expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg['peerDependencies']).toEqual({ '@galanov-and-co/agent': 'workspace:^' });
    expect(pkg['peerDependenciesMeta']).toBeUndefined();
    expect((pkg['devDependencies'] as Record<string, string>)['@galanov-and-co/agent']).toBe(
      'workspace:^',
    );
  });
});
