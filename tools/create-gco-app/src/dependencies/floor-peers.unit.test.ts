import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import semver from 'semver';
import { NEEDED_FLOORS } from './needed-floors.js';

/**
 * `add` holds a project's first-party entry at or above its needed floor, so a project may sit at the floor itself.
 * The floor's own `peerDependencies` must then admit every pin the scaffold catalog holds for them, or a project at the
 * floor fails `strictPeerDependencies`. When an i18n 4.x minor adopts a later FormatJS major and the catalog follows it,
 * floor 4.0.0 still peers the major before: this file goes red until a row in `first-party-floors.test.ts` raises it.
 *
 * WHY A VENDORED TABLE. A floor names a published release, whose `package.json` never changes, so its peers are copied
 * here once. Reading them from the release tag (`git show i18n-v4.0.0:packages/i18n/package.json`) needs the tags, and
 * CI checks out shallow, without them; the npm registry needs the network. Each entry is the release's peers as
 * published: `workspace:^x` is written as `^x`, the form pnpm publishes. To refresh an entry after raising a floor:
 * `git show <package>-v<floor>:<dir>/package.json`, its `peerDependencies`, with `workspace:` dropped.
 */
const FLOOR_PEERS: Readonly<Record<string, { version: string; peers: Readonly<Record<string, string>> }>> = {
  '@galanov-and-co/d1-migrate': { version: '2.1.0', peers: {} },
  '@galanov-and-co/eslint-rules': { version: '4.0.0', peers: { eslint: '^9.39.0 || ^10.0.0' } },
  '@galanov-and-co/gco-doctor': { version: '5.0.0', peers: {} },
  '@galanov-and-co/i18n': {
    version: '4.0.0',
    peers: {
      '@formatjs/intl-datetimeformat': '^8.2.0',
      '@formatjs/intl-getcanonicallocales': '^3.0.0',
      '@formatjs/intl-listformat': '^9.1.0',
      '@formatjs/intl-locale': '^5.0.0',
      '@formatjs/intl-numberformat': '^10.1.0',
      '@formatjs/intl-pluralrules': '^7.1.0',
      '@formatjs/intl-relativetimeformat': '^13.0.3',
      '@types/react': '^19.0.0',
      react: '^19.0.0',
    },
  },
  '@galanov-and-co/i18n-cli': {
    version: '7.0.0',
    peers: {
      '@galanov-and-co/agent': '^1.0.0',
      '@galanov-and-co/agent-claude': '^1.0.0',
      '@galanov-and-co/agent-codex': '^1.0.0',
    },
  },
  '@galanov-and-co/openapi-toolkit': { version: '2.2.0', peers: {} },
  '@galanov-and-co/postgres-migrate': { version: '3.2.0', peers: {} },
};

/** Where each first-party package lives in this repository, for the check against its current `package.json`. */
const SOURCES: Readonly<Record<string, string>> = {
  '@galanov-and-co/d1-migrate': 'tools/d1-migrate',
  '@galanov-and-co/eslint-rules': 'packages/eslint-rules',
  '@galanov-and-co/gco-doctor': 'tools/gco-doctor',
  '@galanov-and-co/i18n': 'packages/i18n',
  '@galanov-and-co/i18n-cli': 'tools/i18n-cli',
  '@galanov-and-co/openapi-toolkit': 'packages/openapi-toolkit',
  '@galanov-and-co/postgres-migrate': 'tools/postgres-migrate',
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '../..');
const REPO = path.resolve(TOOL, '../..');

const catalog = (
  parse(readFileSync(path.join(TOOL, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf8')) as {
    catalog: Record<string, string>;
  }
).catalog;

/** Each floor's peer that the scaffold catalog pins, with the pin. */
const PINNED_PEERS = Object.entries(FLOOR_PEERS).flatMap(([name, { version, peers }]) =>
  Object.entries(peers)
    .filter(([peer]) => catalog[peer] !== undefined)
    .map(([peer, range]) => ({ name, version, peer, range, pin: catalog[peer]! })),
);

describe("the needed floors' peers admit the catalog's pins", () => {
  it('holds a peer entry for exactly the needed floors, each at its floor', () => {
    expect(Object.fromEntries(Object.entries(FLOOR_PEERS).map(([name, { version }]) => [name, version]))).toEqual(
      NEEDED_FLOORS,
    );
  });

  // The title leaves out the pin, so a Renovate bump of it renames no inventory ID.
  it.each(PINNED_PEERS)('$name $version peers $peer at $range, admitting the catalog pin', ({ peer, range, pin }) => {
    expect(semver.satisfies(pin, range), `the catalog pins ${peer} ${pin}`).toBe(true);
  });

  // The rows above are filtered on the catalog: a renamed or dropped pin must not drop i18n's FormatJS rows unseen.
  it("checks every @formatjs peer of i18n's floor against a catalog pin", () => {
    const formatjs = Object.keys(FLOOR_PEERS['@galanov-and-co/i18n']!.peers).filter((peer) =>
      peer.startsWith('@formatjs/'),
    );
    expect(formatjs.length).toBeGreaterThan(0);
    expect(formatjs.filter((peer) => catalog[peer] === undefined)).toEqual([]);
  });

  // A floor at its package's current release is checked against that package.json, so the copy cannot drift from the
  // source it was taken from while the two are one release. One test, not one per package: which packages sit at
  // their floor changes with each release, and a per-package row would rename inventory IDs in a release PR.
  it("holds the peers of each floor at its package's current release as its package.json publishes them", () => {
    const drift = Object.entries(FLOOR_PEERS).flatMap(([name, { version, peers }]) => {
      const current = JSON.parse(readFileSync(path.join(REPO, SOURCES[name]!, 'package.json'), 'utf8')) as {
        version: string;
        peerDependencies?: Record<string, string>;
      };
      if (current.version !== version) return [];
      const published = Object.fromEntries(
        Object.entries(current.peerDependencies ?? {}).map(([peer, range]) => [peer, range.replace(/^workspace:/, '')]),
      );
      return isDeepStrictEqual(published, peers) ? [] : [{ name, published, copied: peers }];
    });
    expect(drift).toEqual([]);
  });
});
