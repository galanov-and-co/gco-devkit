/**
 * The catalog-boundary derivation, fixture-proven inside devkit.
 *
 * WHY THIS FILE EXISTS, AND WHY IT IS NOT A SECOND DERIVATION. `expo-coupled.ts`
 * — 11711 B of hand-maintained partition plus a 13553 B test — is deleted in the
 * same change as this file lands, and this is what stands in its place. The
 * derivation itself is NOT duplicated here: it ships exactly once, at
 * `templates/components/mobile/tools/expo-catalog.mjs`, and this file imports
 * that engine. A design whose whole thesis is "derive, never list" cannot
 * plausibly answer the deletion of one hand-maintained list with two copies of
 * its replacement, and a second copy is a drift surface with no gate on it.
 *
 * WHY IT SITS IN `parity/` RATHER THAN AT THE PATH THE PLAN NAMED. Phase 2 step
 * 2.17 names `src/dependencies/catalog-boundary.{ts,test.ts}`, written on the
 * premise that Phase 3 would EMIT devkit's copy into the template. Phase 3
 * landed the other way round — engine and both Jest suites shipped in the
 * template tree first — so the artefact that was still missing is a
 * devkit-runnable FIXTURE proof, not a second implementation. `parity/` is this
 * package's own home for a devkit test that imports a template module: it is the
 * only tree collected by the `templates` vitest project rather than the
 * `scaffolder` one (`scripts/template-unit-tests.ts`), and a file under `src/`
 * would be collected by both.
 *
 * WHY FIXTURES AND NOT THE REAL TREE, AND WHY NO BOX MAY CLAIM OTHERWISE.
 * `gco-devkit/pnpm-workspace.yaml` declares `packages: ['configs/*','packages/*','tools/*']`
 * and ZERO named catalogs; there is no mobile importer anywhere in the repository;
 * the only `expo` present is a mirror devDependency of this package; and the
 * template's mobile package is a `.eta` that is never installed. None of the four
 * manipulations below is expressible against that tree. Fixtures are what make
 * the failure modes constructible at all — they are not a substitute for the real
 * install, which is where the scaffold (step 3.2f) and nightale (step 4.4d) run
 * the same engine.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  boundaryFindings,
  deriveExpoOwned,
  GateDidNotRun,
  readCatalogExpo,
  staleExclusions,
  type Exclusion,
} from '../templates/components/mobile/tools/expo-catalog.mjs';

/* -------------------------------------------------------------------------- */
/* The fixture                                                                 */
/* -------------------------------------------------------------------------- */

const EXPO_VERSION = '57.0.12';

/**
 * What `expo@57.0.12`'s manifest blesses, trimmed to the members these
 * assertions range over. The real manifest carries 123 keys; the count is
 * app- and version-specific and is deliberately not asserted here — the
 * non-vacuity floors belong to the real-tree runs, which have a real tree.
 */
const BUNDLED: Record<string, string> = {
  'expo-router': '~57.0.12',
  'expo-status-bar': '~57.0.1',
  'jest-expo': '~57.0.4',
  'react-native': '0.86.2',
};

/** `expo`'s own `dependencies` — R3's source. */
const EXPO_DEPENDENCIES: Record<string, string> = {
  'babel-preset-expo': '~57.0.6',
};

/** The mobile package's declarations, as written. */
const DECLARED: Record<string, string> = {
  expo: 'catalog:expo',
  'expo-router': 'catalog:expo',
  'expo-status-bar': 'catalog:expo',
  'react-native': 'catalog:expo',
  'jest-expo': 'catalog:expo',
  'babel-preset-expo': 'catalog:expo',
  'react-test-renderer': 'catalog:expo',
  '@expo/html-elements': 'catalog:expo',
  eslint: 'catalog:mobile',
  jest: 'catalog:mobile',
  '@react-native/jest-preset': 'catalog:mobile',
};

/** `catalogs.expo`, in the shape the workspace file writes it. */
const CATALOG_EXPO: Record<string, string> = {
  expo: EXPO_VERSION,
  'expo-router': '~57.0.12',
  'expo-status-bar': '~57.0.1',
  'react-native': '0.86.2',
  'jest-expo': '~57.0.4',
  'babel-preset-expo': '~57.0.6',
  'react-test-renderer': '19.2.3',
  '@expo/html-elements': '57.0.0',
};

/** `node_modules` manifests the derivation resolves from the mobile package. */
const INSTALLED: Record<string, Record<string, unknown>> = {
  expo: { name: 'expo', version: EXPO_VERSION, dependencies: EXPO_DEPENDENCIES },
  // R4's one member here: `jest-expo` depends on `react-test-renderer` EXACTLY.
  'jest-expo': {
    name: 'jest-expo',
    version: '57.0.4',
    dependencies: { 'react-test-renderer': '19.2.3' },
    // A caret peer is not exact, so it fixes nothing and must not derive.
    peerDependencies: { '@react-native/jest-preset': '^0.86.2' },
  },
  // R4 reads NON-OPTIONAL entries only. `react-native` peers
  // `@react-native/jest-preset` at an exact version and then marks it optional,
  // which is precisely why that package is a `catalog:mobile` member.
  'react-native': {
    name: 'react-native',
    version: '0.86.2',
    peerDependencies: { '@react-native/jest-preset': '0.86.2' },
    peerDependenciesMeta: { '@react-native/jest-preset': { optional: true } },
  },
  // R5: Expo's namespace at the SDK's major, so membership without a spec.
  '@expo/html-elements': { name: '@expo/html-elements', version: '57.0.0' },
  'react-test-renderer': { name: 'react-test-renderer', version: '19.2.3' },
  'babel-preset-expo': { name: 'babel-preset-expo', version: '57.0.6' },
  eslint: { name: 'eslint', version: '9.39.5' },
  jest: { name: 'jest', version: '29.7.0' },
  '@react-native/jest-preset': { name: '@react-native/jest-preset', version: '0.86.2' },
};

interface FixtureOptions {
  declared?: Record<string, string>;
  catalogExpo?: Record<string, string>;
  /** Omit `expo` from `node_modules` — the could-not-run case. */
  withoutExpo?: boolean;
}

interface Fixture {
  mobileDir: string;
  workspaceFile: string;
}

const roots: string[] = [];

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function makeFixture(options: FixtureOptions = {}): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gco-catalog-boundary-'));
  roots.push(root);

  const mobileDir = path.join(root, 'mobile', 'app');
  writeJson(path.join(mobileDir, 'package.json'), {
    name: '@mobile/app',
    version: '0.0.1',
    dependencies: options.declared ?? DECLARED,
  });

  for (const [name, manifest] of Object.entries(INSTALLED)) {
    if (options.withoutExpo === true && name === 'expo') continue;
    writeJson(path.join(mobileDir, 'node_modules', name, 'package.json'), manifest);
  }
  if (options.withoutExpo !== true) {
    writeJson(path.join(mobileDir, 'node_modules', 'expo', 'bundledNativeModules.json'), BUNDLED);
  }

  const catalogExpo = options.catalogExpo ?? CATALOG_EXPO;
  const workspaceFile = path.join(root, 'pnpm-workspace.yaml');
  const lines = [
    'packages:',
    "  - 'mobile/*'",
    'catalogs:',
    '  expo:',
    ...Object.entries(catalogExpo).map(([name, spec]) => `    '${name}': '${spec}'`),
    '  mobile:',
    "    eslint: '^9.39.0'",
    '',
  ];
  writeFileSync(workspaceFile, lines.join('\n'), 'utf8');

  return { mobileDir, workspaceFile };
}

function findings(fixture: Fixture, exclusions: Exclusion[] = []): string[] {
  return boundaryFindings({
    tree: deriveExpoOwned({ mobileDir: fixture.mobileDir }),
    catalogExpo: readCatalogExpo({ workspaceFile: fixture.workspaceFile }),
    exclusions,
  });
}

/** `declared` with one key's catalog reference rewritten. */
function movedTo(name: string, reference: string): Record<string, string> {
  return { ...DECLARED, [name]: reference };
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/* -------------------------------------------------------------------------- */

describe('the derivation reaches what the pinned SDK decides, and nothing else', () => {
  it('derives by rule, and reaches no free package the mobile importer declares', () => {
    const tree = deriveExpoOwned({ mobileDir: makeFixture().mobileDir });

    expect(tree.expoVersion).toBe(EXPO_VERSION);
    expect(tree.packageName).toBe('@mobile/app');

    const byRule = (name: string): string | undefined => tree.members.get(name)?.rule;
    expect(byRule('expo')).toBe('R1');
    expect(byRule('expo-router')).toBe('R2');
    expect(byRule('jest-expo')).toBe('R2');
    expect(byRule('babel-preset-expo')).toBe('R3');
    expect(byRule('@expo/html-elements')).toBe('R5');
    expect(byRule('react-test-renderer')).toBe('R4');

    // The free set, in both directions at once. `@react-native/jest-preset` is
    // the load-bearing one: `react-native` peers it EXACTLY and then marks it
    // optional, and `jest-expo`'s non-optional peer is a caret — so under the
    // corrected R4 nothing derives it, and it is a `catalog:mobile` member.
    for (const free of ['eslint', 'jest', '@react-native/jest-preset']) {
      expect(tree.members.has(free), `${free} must not be derived`).toBe(false);
    }
  });

  it('fixes R5 membership without a spec, because a namespace decides no version', () => {
    const tree = deriveExpoOwned({ mobileDir: makeFixture().mobileDir });
    expect(tree.members.get('@expo/html-elements')?.spec).toBeNull();
    expect(tree.members.get('react-test-renderer')?.spec).toBe('19.2.3');
  });

  it('passes clean on the conforming fixture — the control for every case below', () => {
    expect(findings(makeFixture())).toEqual([]);
  });
});

describe('assertion [1] — a derived member must be declared catalog:expo', () => {
  it('fires when a blessed package escapes the frozen catalog', () => {
    const result = findings(makeFixture({ declared: movedTo('expo-router', 'catalog:mobile') }));
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('[1] expo-router is Expo-owned (R2:');
    expect(result[0]).toContain('blessed as ~57.0.12');
    expect(result[0]).toContain('Move it to catalog:expo.');
  });

  it('fires on the R4 member, quoting the package that pins it', () => {
    const result = findings(
      makeFixture({ declared: movedTo('react-test-renderer', 'catalog:mobile') }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('[1] react-test-renderer is Expo-owned (R4:');
    expect(result[0]).toContain('pinned exactly (19.2.3) by jest-expo@57.0.4 dependencies');
  });
});

describe("assertion [1]'s spec half — the version gate these three had nowhere", () => {
  // `bundled-natives.ts` says it in its own doc comment: keys absent from
  // `bundledNativeModules.json` are NOT judged — `expo` itself,
  // `babel-preset-expo`, `@react-native/jest-preset` and the Jest/ESLint
  // tooling. `expo` is covered by R1 and `@react-native/jest-preset` is no
  // longer a member, which left `babel-preset-expo` (R3), `react-test-renderer`
  // (R4) and `@expo/html-elements` (R5) graded by nothing at all: the boundary
  // test passed on membership alone, and `expo-doctor` grades RESOLVED versions
  // so a stale tilde floor satisfies it.
  it('fires when babel-preset-expo drifts off the spec expo itself declares', () => {
    const result = findings(
      makeFixture({ catalogExpo: { ...CATALOG_EXPO, 'babel-preset-expo': '~57.0.2' } }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('[1] babel-preset-expo is Expo-owned (R3:');
    expect(result[0]).toContain('expected "~57.0.6", found "~57.0.2"');
  });

  it('fires when react-test-renderer drifts off the react it must match exactly', () => {
    const result = findings(
      makeFixture({ catalogExpo: { ...CATALOG_EXPO, 'react-test-renderer': '^19.2.3' } }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('expected "19.2.3", found "^19.2.3"');
  });

  it('grades @expo/html-elements on membership only — R5 produces no spec to compare', () => {
    // Its major tracks the SDK, so membership is the whole claim. A spec
    // comparison here would be inventing an authority the derivation does not
    // have.
    expect(
      findings(makeFixture({ catalogExpo: { ...CATALOG_EXPO, '@expo/html-elements': '57.0.1' } })),
    ).toEqual([]);
  });
});

describe('assertion [2] — a catalog:expo reference must be derivable', () => {
  it('fires when a free package is parked in the frozen catalog', () => {
    // This is what replaces the exception list: there is no place to write
    // "jest is fine here", so parking it fails by construction.
    const result = findings(
      makeFixture({
        declared: movedTo('jest', 'catalog:expo'),
        catalogExpo: { ...CATALOG_EXPO, jest: '^29.7.0' },
      }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('[2] jest is referenced as catalog:expo');
    expect(result[0]).toContain('R1–R5 all miss it');
  });
});

describe('assertion [3] — every catalogs.expo key must be declared', () => {
  it('fires on a stale entry the app no longer declares', () => {
    const result = findings(
      makeFixture({ catalogExpo: { ...CATALOG_EXPO, 'expo-camera': '~57.0.4' } }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('[3] catalogs.expo carries "expo-camera"');
    expect(result[0]).toContain('@mobile/app declares it nowhere');
  });
});

describe('could not run is not a pass', () => {
  it('raises GateDidNotRun when expo is not installed', () => {
    const fixture = makeFixture({ withoutExpo: true });
    expect(() => deriveExpoOwned({ mobileDir: fixture.mobileDir })).toThrow(GateDidNotRun);
    expect(() => deriveExpoOwned({ mobileDir: fixture.mobileDir })).toThrow(
      /`expo` is not installed/,
    );
  });

  it('raises rather than reading a workspace file with no catalogs.expo block', () => {
    const fixture = makeFixture();
    writeFileSync(fixture.workspaceFile, 'packages:\n  - mobile/*\n', 'utf8');
    expect(() => readCatalogExpo({ workspaceFile: fixture.workspaceFile })).toThrow(GateDidNotRun);
  });
});

describe('the exclusion list polices itself', () => {
  // The list is the ONLY list the design admits, it is expected to be empty, and
  // its retirement is not routed through `check-stale-overrides` — that tool
  // reads JSON and YAML, and this list lives inside a TypeScript module it
  // neither reads nor could. The authority is the derivation itself: re-run it
  // without the entry, and an entry that changes nothing suppresses nothing.
  const live: Exclusion = {
    name: 'react-test-renderer',
    reason: 'fixture: stands in for a real over-reach so the mechanism is exercised',
    expiry: 'fixture: never — this entry exists only inside this test',
  };
  const stale: Exclusion = {
    name: '@sentry/core',
    reason: 'fixture: the app does not declare this package, so nothing is suppressed',
    expiry: 'fixture: never — this entry exists only inside this test',
  };

  it('reports an entry that suppresses nothing, naming it and its reason', () => {
    const fixture = makeFixture({ declared: movedTo('react-test-renderer', 'catalog:mobile') });
    const tree = deriveExpoOwned({ mobileDir: fixture.mobileDir });
    const catalogExpo = readCatalogExpo({ workspaceFile: fixture.workspaceFile });

    const reported = staleExclusions({
      run: (exclusions) => boundaryFindings({ tree, catalogExpo, exclusions }),
      exclusions: [live, stale],
    });

    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('@sentry/core');
    expect(reported[0]).toContain('suppresses nothing');
  });

  it('leaves a still-needed entry alone — the other direction', () => {
    const fixture = makeFixture({ declared: movedTo('react-test-renderer', 'catalog:mobile') });
    const tree = deriveExpoOwned({ mobileDir: fixture.mobileDir });
    const catalogExpo = readCatalogExpo({ workspaceFile: fixture.workspaceFile });

    // With the live entry present the boundary is clean; without it, it fails.
    expect(boundaryFindings({ tree, catalogExpo, exclusions: [live] })).toEqual([]);
    expect(boundaryFindings({ tree, catalogExpo, exclusions: [] })).toHaveLength(1);

    expect(
      staleExclusions({
        run: (exclusions) => boundaryFindings({ tree, catalogExpo, exclusions }),
        exclusions: [live],
      }),
    ).toEqual([]);
  });
});
