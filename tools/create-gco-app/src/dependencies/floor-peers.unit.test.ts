import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import semver from 'semver';
import { NEEDED_FLOORS } from './needed-floors.js';

/**
 * `add` holds a project's first-party entry at or above its needed floor, so a project may sit at the floor itself.
 * The floor's own `peerDependencies` must then admit every pin the scaffold catalog holds for them, or a project at the
 * floor fails `strictPeerDependencies`. When an i18n 4.x minor adopts a later FormatJS major and the catalog follows it,
 * the floor still peers the major before: this file goes red until a row in `first-party-floors.test.ts` raises it.
 *
 * WHY A VENDORED TABLE. A floor names a published release, whose `package.json` never changes, so its peers are copied
 * here once. Reading them from the release tag (`git show i18n-v4.1.0:packages/i18n/package.json`) needs the tags, and
 * CI checks out shallow, without them; the npm registry needs the network. Each entry is the release's peers as
 * published: `workspace:^x` is written as `^x`, the form pnpm publishes. To write an entry when a floor is raised, take
 * the `peerDependencies` of `git show <package>-v<floor>:<dir>/package.json`, with `workspace:` dropped; that is the
 * one check the entry needs, since the release never changes. Never check the table against the workspace's
 * `package.json`: main's `version` equals the last release while its peers can carry unreleased edits, so such a check
 * goes red on a routine peer change and turns green only by copying unpublished peers into a published release's row.
 */
const FLOOR_PEERS: Readonly<Record<string, { version: string; peers: Readonly<Record<string, string>> }>> = {
  '@galanov-and-co/config-eslint': {
    version: '4.1.1',
    peers: {
      '@eslint/js': '^9.39.0 || ^10.0.0',
      eslint: '^9.39.0 || ^10.0.0',
      'eslint-config-prettier': '^10.1.0',
      'eslint-plugin-import-x': '^4.17.1',
      'eslint-plugin-promise': '^7.2.0',
      globals: '^17.3.0',
      'typescript-eslint': '^8.54.0',
    },
  },
  '@galanov-and-co/config-stylelint': {
    version: '1.2.1',
    peers: {
      'postcss-html': '^1.0.0 || ^2.0.0',
      stylelint: '^17.10.0 || ^18.0.0',
      'stylelint-config-standard': '^40.0.0 || ^41.0.0',
    },
  },
  '@galanov-and-co/d1-migrate': { version: '2.1.0', peers: {} },
  '@galanov-and-co/do-scheduler': { version: '2.0.0', peers: {} },
  '@galanov-and-co/eslint-rules': { version: '5.1.0', peers: { eslint: '^9.39.0 || ^10.0.0' } },
  '@galanov-and-co/gco-doctor': { version: '7.6.0', peers: {} },
  '@galanov-and-co/i18n': {
    version: '4.4.1',
    peers: {
      '@formatjs/intl-datetimeformat': '^8.2.0',
      '@formatjs/intl-getcanonicallocales': '^3.0.0 || ^4.0.0',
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
    version: '8.2.0',
    peers: {
      '@galanov-and-co/agent': '^1.0.0',
      '@galanov-and-co/agent-claude': '^1.0.0',
      '@galanov-and-co/agent-codex': '^1.0.0',
    },
  },
  '@galanov-and-co/openapi-toolkit': { version: '2.2.0', peers: {} },
  '@galanov-and-co/postgres-migrate': { version: '3.2.0', peers: {} },
  '@galanov-and-co/ui-checks': {
    version: '0.2.0',
    peers: { '@axe-core/playwright': '^4.10.0', '@playwright/test': '^1.60.0' },
  },
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '../..');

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
});
