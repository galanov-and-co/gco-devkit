/**
 * Every `@formatjs/*` peer range admits both the exact version the package is tested on (its devDependency pin)
 * and the lowest version it supports. A consumer pinned to that lowest version under `strictPeerDependencies`
 * must still resolve this package: 2.4.0's `^7.8.0` for intl-datetimeformat failed nightale's 7.5.2 with
 * ERR_PNPM_PEER_DEP_ISSUES.
 *
 * A floor rises above a major's first release only where a language's data does not load, or an export is missing,
 * below it, measured one peer at a time:
 * - intl-datetimeformat 7.5.2: 7.0.0–7.0.4 do not export `./add-golden-tz.js`, which `readTimeZoneData`
 *   imports. 7.5.2 passes apart from `haw`'s and `ps`'s date data, which the README records.
 * - intl-listformat 8.3.13, intl-numberformat 9.3.14, intl-relativetimeformat 12.3.13: at 8.0.0, 9.0.0 and
 *   12.0.0 some languages' list, number or relative-time data do not load, and the Workers config fails at
 *   startup. Each floor is the version nightale pins, where every language's data loads. The suites expect
 *   intl-listformat 8.4.0's he list (`A ו-B`), which 8.3.x does not print.
 * - intl-getcanonicallocales 3.0.0, intl-locale 5.0.0, intl-pluralrules 6.0.0: no load failure was measured at .0.0.
 *   Only the React Native entry imports these three, so the suites exercise them less than the others. The suites
 *   expect intl-pluralrules 6.4.0's plural selections, some of which 6.3.15 makes differently.
 *
 * A range starts exactly at its lowest supported version, so a floor lowered below a measured failure is caught
 * too, and it refuses the next major, which no version here was measured on.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
  devDependencies: Record<string, string>;
};

const LOWEST_SUPPORTED: Readonly<Record<string, string>> = {
  '@formatjs/intl-datetimeformat': '7.5.2',
  '@formatjs/intl-getcanonicallocales': '3.0.0',
  '@formatjs/intl-listformat': '8.3.13',
  '@formatjs/intl-locale': '5.0.0',
  '@formatjs/intl-numberformat': '9.3.14',
  '@formatjs/intl-pluralrules': '6.0.0',
  '@formatjs/intl-relativetimeformat': '12.3.13',
};

const formatjsPeers = Object.entries(manifest.peerDependencies).filter(([name]) => name.startsWith('@formatjs/'));

describe('FormatJS peer ranges', () => {
  it('names a lowest supported version for every FormatJS peer, and only for those', () => {
    expect(formatjsPeers.map(([name]) => name).sort()).toEqual(Object.keys(LOWEST_SUPPORTED).sort());
  });

  it.each(formatjsPeers)('%s (%s) admits its lowest supported version', (name, range) => {
    const lowest = LOWEST_SUPPORTED[name];
    expect(lowest, name).toBeDefined();
    expect(semver.satisfies(lowest ?? '', range), `${range} admits ${String(lowest)}`).toBe(true);
  });

  it.each(formatjsPeers)('%s (%s) starts at its lowest supported version, no lower', (name, range) => {
    expect(semver.minVersion(range)?.version, `${range} starts at ${String(LOWEST_SUPPORTED[name])}`).toBe(
      LOWEST_SUPPORTED[name],
    );
  });

  it.each(formatjsPeers)('%s (%s) admits its exact tested version', (name, range) => {
    const tested = manifest.devDependencies[name] ?? '';
    expect(semver.valid(tested), `${name} is pinned exactly in devDependencies`).toBe(tested);
    expect(semver.satisfies(tested, range), `${range} admits ${tested}`).toBe(true);
  });

  it.each(formatjsPeers)('%s (%s) refuses the next major', (name, range) => {
    const lowest = LOWEST_SUPPORTED[name] ?? '';
    const next = `${String(semver.major(lowest) + 1)}.0.0`;
    expect(semver.satisfies(next, range), `${range} refuses ${next}`).toBe(false);
  });

  it.each(formatjsPeers)('%s stays optional', (name) => {
    expect(manifest.peerDependenciesMeta[name]?.optional).toBe(true);
  });
});
