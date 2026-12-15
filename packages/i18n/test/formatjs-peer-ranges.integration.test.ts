/**
 * Every `@formatjs/*` peer range admits both the exact version the package is tested on (its devDependency pin)
 * and the lowest version it supports. A consumer pinned to that lowest version under `strictPeerDependencies`
 * must still resolve this package: 2.4.0's `^7.8.0` for intl-datetimeformat failed nightale's 7.5.2 with
 * ERR_PNPM_PEER_DEP_ISSUES.
 *
 * A floor rises above a major's first release only where a language's data does not load, or an export is missing,
 * below it. On the majors built on CLDR 49 only the tested releases were measured, so the floors of
 * intl-datetimeformat 8.2.0, intl-listformat 9.1.0, intl-numberformat 10.1.0, intl-pluralrules 7.1.0 and
 * intl-relativetimeformat 13.0.3 are those releases: the carried data of gn, pap, ts and tpi was measured loading
 * into them, and into no earlier release of their majors.
 * - intl-getcanonicallocales 3.0.0, intl-locale 5.0.0: no load failure was measured at .0.0. Only the React Native
 *   entry imports these two, so the suites exercise them less than the others.
 *
 * A range starts exactly at its lowest supported version, so a floor lowered below a measured failure is caught
 * too, and it refuses the major after the highest one it admits, which no version here was measured on.
 * - intl-getcanonicallocales admits 3 and 4: 4.0.0 is the tested release.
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
  '@formatjs/intl-datetimeformat': '8.2.0',
  '@formatjs/intl-getcanonicallocales': '3.0.0',
  '@formatjs/intl-listformat': '9.1.0',
  '@formatjs/intl-locale': '5.0.0',
  '@formatjs/intl-numberformat': '10.1.0',
  '@formatjs/intl-pluralrules': '7.1.0',
  '@formatjs/intl-relativetimeformat': '13.0.3',
};

/** The highest major any `||` alternative of the range starts in. */
function highestAdmittedMajor(range: string): number {
  const starts = new semver.Range(range).set.map((comparators) => semver.minVersion(comparators.map((c) => c.value).join(' ')));
  return Math.max(...starts.map((start) => start?.major ?? 0));
}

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

  it.each(formatjsPeers)('%s (%s) refuses the next major', (_name, range) => {
    const next = `${String(highestAdmittedMajor(range) + 1)}.0.0`;
    expect(semver.satisfies(next, range), `${range} refuses ${next}`).toBe(false);
  });

  it.each(formatjsPeers)('%s stays optional', (name) => {
    expect(manifest.peerDependenciesMeta[name]?.optional).toBe(true);
  });
});
