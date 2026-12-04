import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { firstPartyPinRefusal, isExactVersion } from './catalog-shape.js';

/**
 * Every default and `mobile` catalog entry is one exact release (gco-devkit#1232). pnpm judges each version's age on
 * its own, so a range admits a release whose exact-pinned siblings are still inside the 7-day gate, and the install
 * fails with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`. An exact pin, chosen once its whole exact closure has cleared the
 * gate, cannot.
 *
 * A first-party pin is held to the shared relation: at or below its package's workspace version, any major below
 * included, since Renovate moves it only after the release publishes. `catalog:expo` keeps the spec shape the Expo SDK
 * publishes, exact or tilde; `bundled-natives.test.ts` holds it, so it is not read here. orval is pinned twice, here
 * and as openapi-toolkit's exact devDependency, and the two must agree inside the toolkit's peer range: the toolkit's
 * suites run on its pin, and every scaffold installs the catalog's.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const CATALOG = path.resolve(HERE, '../../dependencies/pnpm/pnpm-workspace.yaml');
const TOOLKIT_MANIFEST = path.join(REPO_ROOT, 'packages/openapi-toolkit/package.json');
const FIRST_PARTY_SCOPE = '@galanov-and-co/';
const CHECKED_CATALOGS = ['default', 'mobile'] as const;

type Entries = Readonly<Record<string, unknown>>;

interface CatalogFile {
  readonly catalog?: Entries;
  readonly catalogs?: Readonly<Record<string, Entries>>;
}

interface ToolkitManifest {
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

function workspaceVersions(): Map<string, string> {
  const versions = new Map<string, string>();
  for (const dir of ['packages', 'tools', 'configs']) {
    for (const entry of readdirSync(path.join(REPO_ROOT, dir))) {
      const manifestPath = path.join(REPO_ROOT, dir, entry, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown; version?: unknown };
      if (typeof manifest.name === 'string' && typeof manifest.version === 'string') {
        versions.set(manifest.name, manifest.version);
      }
    }
  }
  return versions;
}

/** Every reason the catalog breaks the rule, one line each; empty when it holds. */
function refusals(file: CatalogFile, workspace: ReadonlyMap<string, string>, toolkit: ToolkitManifest): string[] {
  const found: string[] = [];
  const sections: [string, Entries | undefined][] = CHECKED_CATALOGS.map((name) => [
    name,
    name === 'default' ? file.catalog : file.catalogs?.[name],
  ]);
  for (const [section, entries] of sections) {
    if (entries === undefined || Object.keys(entries).length === 0) {
      found.push(`catalog ${section}: no entries read`);
      continue;
    }
    for (const [name, spec] of Object.entries(entries)) {
      if (name.startsWith(FIRST_PARTY_SCOPE)) {
        const version = workspace.get(name);
        const refusal =
          version === undefined ? 'has no workspace package' : firstPartyPinRefusal(spec, version);
        if (refusal !== undefined) found.push(`catalog ${section}: ${name} ${refusal}`);
      } else if (!isExactVersion(spec)) {
        found.push(`catalog ${section}: ${name} ${JSON.stringify(spec)} is not an exact version`);
      }
    }
  }
  const orval = file.catalog?.['orval'];
  const devPin = toolkit.devDependencies?.['orval'];
  const peer = toolkit.peerDependencies?.['orval'];
  if (orval !== devPin) {
    found.push(`orval ${JSON.stringify(orval)} differs from openapi-toolkit's devDependency ${JSON.stringify(devPin)}`);
  }
  if (typeof orval !== 'string' || peer === undefined || !semver.satisfies(orval, peer)) {
    found.push(`orval ${JSON.stringify(orval)} is outside openapi-toolkit's peer range ${JSON.stringify(peer)}`);
  }
  return found;
}

const realCatalog = parse(readFileSync(CATALOG, 'utf8')) as CatalogFile;
const realWorkspace = workspaceVersions();
const realToolkit = JSON.parse(readFileSync(TOOLKIT_MANIFEST, 'utf8')) as ToolkitManifest;

/** The real catalog with one default entry replaced. */
function withDefault(name: string, spec: string): CatalogFile {
  return { ...realCatalog, catalog: { ...realCatalog.catalog, [name]: spec } };
}

function firstPartyEntry(): [string, string] {
  const entry = Object.entries(realCatalog.catalog ?? {}).find(
    ([name, spec]) => name.startsWith(FIRST_PARTY_SCOPE) && typeof spec === 'string' && semver.major(spec) >= 1,
  );
  if (entry === undefined) throw new Error('the catalog names no first-party entry at 1.0.0 or above');
  return [entry[0], realWorkspace.get(entry[0]) ?? ''];
}

describe('the template catalog pins every default and mobile entry exactly', () => {
  it('holds on the real catalog, the workspace and openapi-toolkit', () => {
    expect(refusals(realCatalog, realWorkspace, realToolkit)).toEqual([]);
  });

  it('reads both catalogs, so an empty read is not a pass', () => {
    expect(Object.keys(realCatalog.catalog ?? {}).length).toBeGreaterThan(100);
    expect(Object.keys(realCatalog.catalogs?.['mobile'] ?? {}).length).toBeGreaterThan(0);
    expect(refusals({}, realWorkspace, realToolkit)).toEqual(
      expect.arrayContaining(['catalog default: no entries read', 'catalog mobile: no entries read']),
    );
  });

  it('leaves catalog:expo to bundled-natives.test.ts', () => {
    const tilde = { ...realCatalog, catalogs: { ...realCatalog.catalogs, expo: { 'expo-router': '~58.0.30' } } };
    expect(refusals(tilde, realWorkspace, realToolkit)).toEqual([]);
  });

  it('refuses a caret entry', () => {
    expect(refusals(withDefault('zod', '^4.6.7'), realWorkspace, realToolkit)).toEqual([
      'catalog default: zod "^4.6.7" is not an exact version',
    ]);
  });

  it('refuses a caret entry in the mobile catalog', () => {
    const file = { ...realCatalog, catalogs: { ...realCatalog.catalogs, mobile: { jest: '^30.5.2' } } };
    expect(refusals(file, realWorkspace, realToolkit)).toEqual([
      'catalog mobile: jest "^30.5.2" is not an exact version',
    ]);
  });

  it('refuses a union', () => {
    expect(refusals(withDefault('zod', '4.6.7 || 4.6.6'), realWorkspace, realToolkit)).toEqual([
      'catalog default: zod "4.6.7 || 4.6.6" is not an exact version',
    ]);
  });

  it('refuses a first-party pin above its workspace version', () => {
    const [name, version] = firstPartyEntry();
    const above = semver.inc(version, 'patch') ?? '';
    expect(refusals(withDefault(name, above), realWorkspace, realToolkit)).toEqual([
      `catalog default: ${name} ${above} is above the workspace's ${version}`,
    ]);
  });

  it('accepts a first-party pin a patch and a major behind its workspace version', () => {
    const [name, version] = firstPartyEntry();
    const workspace = new Map(realWorkspace).set(name, `${semver.major(version) + 1}.0.1`);
    expect(refusals(withDefault(name, `${semver.major(version) + 1}.0.0`), workspace, realToolkit)).toEqual([]);
    expect(refusals(realCatalog, workspace, realToolkit)).toEqual([]);
  });

  it("refuses an orval pin one patch off openapi-toolkit's devDependency", () => {
    const pin = realToolkit.devDependencies?.['orval'] ?? '';
    const off = semver.inc(pin, 'patch') ?? '';
    expect(refusals(withDefault('orval', off), realWorkspace, realToolkit)).toEqual([
      `orval "${off}" differs from openapi-toolkit's devDependency "${pin}"`,
    ]);
  });

  it("refuses an orval pin outside openapi-toolkit's peer range", () => {
    const toolkit = { ...realToolkit, devDependencies: { ...realToolkit.devDependencies, orval: '8.30.0' } };
    expect(refusals(withDefault('orval', '8.30.0'), realWorkspace, toolkit)).toEqual([
      `orval "8.30.0" is outside openapi-toolkit's peer range "${realToolkit.peerDependencies?.['orval']}"`,
    ]);
  });
});
