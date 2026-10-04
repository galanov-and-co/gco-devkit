import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The release registration of `tools/i18n-cli`, modelled on `packages/issues/tests/release-please.unit.test.ts`.
 * `release-as` pinned the first `i18n-cli` release to 3.0.0: with no `i18n-cli-v*` tag, release-please scans back
 * through history and takes becd898's 2.0.1 footer. Left in place, the pin forces every later release to 3.0.0, so the
 * entry is asserted whole. Do not re-add it.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const PACKAGE_PATH = 'tools/i18n-cli';
const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8')) as Record<string, unknown>;

describe('release-please registration of tools/i18n-cli', () => {
  it('registers a node release named i18n-cli, with no release-as pin', () => {
    const packages = readJson('.github/release-please-config.json')['packages'] as Record<string, unknown>;
    expect(packages[PACKAGE_PATH]).toEqual({ 'release-type': 'node', component: 'i18n-cli', 'changelog-path': 'CHANGELOG.md' });
  });

  it('seeds the manifest at the version package.json declares, under the package name that ships gco-i18n', () => {
    const pkg = readJson(`${PACKAGE_PATH}/package.json`);
    expect(pkg['name']).toBe('@galanov-and-co/i18n-cli');
    expect(pkg['bin']).toEqual({ 'gco-i18n': './dist/cli.js' });
    expect(pkg['version']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readJson('.release-please-manifest.json')[PACKAGE_PATH]).toBe(pkg['version']);
  });
});
