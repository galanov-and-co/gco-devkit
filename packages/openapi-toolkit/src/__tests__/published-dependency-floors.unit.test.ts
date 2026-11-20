/**
 * Guards the floors this package PUBLISHES: no `dependencies` or `peerDependencies`
 * range may admit a version below the first release clear of the advisories
 * recorded here. A peer is a floor the consumer installs against, so it is
 * published exactly as a dependency is: orval became a peer (gco-devkit#1232) and
 * keeps its row. A peer may be a `||` union of carets, the shape Renovate widens a
 * peer to, and every member is held to the floor.
 *
 * REGRESSION SNAPSHOT AS OF 2026-09-26, NOT AN ADVISORY MONITOR. The table below
 * records the advisories known on that day (OSV `api.osv.dev/v1/query`) and the
 * first release that clears them. It catches a floor lowered back below them; it
 * cannot see an advisory published later. New advisories reach devkit through
 * `pnpm scan:osv` against the lockfile — and that scan cannot see this defect at
 * all: a consumer receives the RANGE, so a consumer lockfile that resolved an old
 * orval keeps it through every later non-frozen install while devkit's own
 * lockfile sits on a clean version (gco-devkit#378).
 *
 * The first clean version is deliberately NOT the floor the manifest declares:
 * the manifest declares the version devkit's lockfile resolves and tests, which is
 * at or above it. Keeping the two quantities apart is what stops this test from
 * restating the value it checks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

interface Manifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'),
) as Manifest;

const dependencies = manifest.dependencies ?? {};
const peerDependencies = manifest.peerDependencies ?? {};
/** Every range this package publishes: its dependencies and its peers. */
const published: Record<string, string> = { ...dependencies, ...peerDependencies };

interface AdvisoryRecord {
  /** First release clear of every advisory in `advisories`, or `null` when none was known. */
  firstClean: string | null;
  advisories: readonly string[];
}

/**
 * One row per published dependency or peer — one with no row fails the key-set
 * test, so a new one cannot land without a recorded decision.
 */
const ADVISORY_CLEAN_AS_OF_2026_09_26: Record<string, AdvisoryRecord> = {
  // Every 2.x below 2.33.2: `split` path traversal.
  '@redocly/cli': { firstClean: '2.33.2', advisories: ['GHSA-657c-g7qc-r9j2'] },
  // The 5.x line (fixed in 5.2.0, 5.2.1 and 5.2.2 respectively).
  'js-yaml': {
    firstClean: '5.2.2',
    advisories: ['GHSA-g796-fgmg-93mv', 'GHSA-724g-mxrg-4qvm', 'GHSA-pm4m-ph32-ghv5'],
  },
  // Twelve orval advisories (eleven fixed in 8.21.0, GHSA-cxq5-97v7-87j8 in
  // 8.22.0), plus GHSA-2883-xcg3-v3hh (js-yaml < 4.3.2), which orval carries
  // through its EXACT js-yaml pin until 8.31.0 pins 4.3.2. The earlier js-yaml
  // 4.x advisories on that pin are cleared by orval releases below 8.31.0.
  orval: {
    firstClean: '8.31.0',
    advisories: [
      'GHSA-2h9g-j24r-h63g',
      'GHSA-2w86-xfrc-g85r',
      'GHSA-3575-w9fc-c2j6',
      'GHSA-6437-gxhq-pqv8',
      'GHSA-653q-5476-x79g',
      'GHSA-6mr6-jvcr-2f25',
      'GHSA-88f2-fpv8-89q2',
      'GHSA-8j6p-r8jg-mxqh',
      'GHSA-cxq5-97v7-87j8',
      'GHSA-fg9p-mrxr-hvq7',
      'GHSA-p4cg-3328-rvfg',
      'GHSA-w727-8j6c-2rj4',
      'GHSA-2883-xcg3-v3hh',
    ],
  },
  // No OSV record on 2026-09-26 — a decision, recorded, not an omission.
  tsx: { firstClean: null, advisories: [] },
};

type Version = readonly [number, number, number];

/** The floor of a `^MAJOR.MINOR.PATCH` range, or `null` for any other shape. */
function caretFloor(range: string): Version | null {
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * The floors of a published range: one for a dependency's `^MAJOR.MINOR.PATCH`, one per
 * member for a peer's `||` union of carets, or `null` for any other shape.
 */
function rangeFloors(range: string, isPeer: boolean): Version[] | null {
  const members = isPeer ? range.split('||').map((member) => member.trim()) : [range];
  const floors = members.map(caretFloor);
  return floors.every((floor): floor is Version => floor !== null) ? floors : null;
}

function parseVersion(version: string): Version {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) throw new Error(`not a MAJOR.MINOR.PATCH version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isBelow(a: Version, b: Version): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

/** Each published range that admits a version below its first advisory-clean release. */
function floorOffenders(
  ranges: Record<string, string>,
  peers: ReadonlySet<string>,
  table: Record<string, AdvisoryRecord>,
): string[] {
  const offenders: string[] = [];
  // Package names are ASCII identifiers: order them by code unit, never by the
  // runtime's locale (`portfolio/rules/i18n.md` §4).
  for (const [name, range] of Object.entries(ranges).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const floors = rangeFloors(range, peers.has(name));
    const firstClean = table[name]?.firstClean ?? null;
    if (floors === null || firstClean === null) continue;
    for (const floor of floors) {
      if (isBelow(floor, parseVersion(firstClean))) {
        offenders.push(`${name} ${range} admits ${floor.join('.')} < ${firstClean}`);
      }
    }
  }
  return offenders;
}

const PEERS = new Set(Object.keys(peerDependencies));

describe('published dependency floors', () => {
  test('no package is both a dependency and a peer, so one range is published for each', () => {
    expect(Object.keys(dependencies).filter((name) => name in peerDependencies)).toEqual([]);
  });

  test('every published dependency and peer has a recorded advisory decision', () => {
    expect(Object.keys(ADVISORY_CLEAN_AS_OF_2026_09_26).sort()).toEqual(
      Object.keys(published).sort(),
    );
  });

  test('a record names advisories exactly when it names a first clean release', () => {
    const inconsistent = Object.entries(ADVISORY_CLEAN_AS_OF_2026_09_26)
      .filter(([, record]) => (record.firstClean === null) !== (record.advisories.length === 0))
      .map(([name]) => name);

    expect(inconsistent).toEqual([]);
  });

  test('every published range is a ^MAJOR.MINOR.PATCH floor, or a peer union of them', () => {
    const malformed = Object.entries(published)
      .filter(([name, range]) => rangeFloors(range, PEERS.has(name)) === null)
      .map(([name, range]) => `${name} ${range}`);

    expect(malformed).toEqual([]);
  });

  test('no published floor admits a version below its first advisory-clean release', () => {
    expect(floorOffenders(published, PEERS, ADVISORY_CLEAN_AS_OF_2026_09_26)).toEqual([]);
  });

  test('holds every member of a peer union to the floor', () => {
    const peer = new Set(['orval']);
    expect(rangeFloors('^8.46.0 || ^9.0.0', true)).toEqual([
      [8, 46, 0],
      [9, 0, 0],
    ]);
    expect(rangeFloors('^8.46.0 || ^9.0.0', false)).toBeNull();
    expect(rangeFloors('^8.46.0 || >=9', true)).toBeNull();
    expect(
      floorOffenders({ orval: '^8.46.0 || ^9.0.0' }, peer, ADVISORY_CLEAN_AS_OF_2026_09_26),
    ).toEqual([]);
    expect(
      floorOffenders({ orval: '^8.30.0 || ^9.0.0' }, peer, ADVISORY_CLEAN_AS_OF_2026_09_26),
    ).toEqual(['orval ^8.30.0 || ^9.0.0 admits 8.30.0 < 8.31.0']);
  });
});
