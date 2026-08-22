/**
 * The mobile singleton assertion, fixture-proven inside devkit.
 *
 * ONE DERIVATION, TWO ENVIRONMENTS — the same arrangement as
 * `catalog-boundary.unit.test.ts` beside it, and the reasoning is written out
 * there in full: the engine ships once at
 * `templates/components/mobile/tools/expo-catalog.mjs`, this file imports it,
 * and `parity/` is where a devkit test that imports a template module lives.
 *
 * THE ASSERTED SET IS DERIVED — `fixpoint ∩ mobile subtree` — NEVER A HAND LIST,
 * and the case below is why. An earlier revision of the plan named five packages
 * (`react`, `react-dom`, `react-native`, `react-native-reanimated`,
 * `react-native-worklets`) in a design whose thesis is *derive, never list*, and
 * that list was already wrong: the gated nightale tree carries TWO `scheduler`
 * copies — `@shopify/react-native-skia@2.6.2 → react-reconciler@0.31.0 →
 * scheduler@0.25.0` alongside `react-native@0.86.2`'s exact `scheduler@0.27.0` —
 * and both `scheduler` and `react-reconciler` are R4 fixpoint members. The hand
 * list passes while the thing it protects is broken. The second `describe` below
 * is that exact tree, and it fails.
 *
 * WHY THE SUBTREE IS BUILT BY HAND HERE RATHER THAN WALKED. `readSubtree` carries
 * a non-vacuity floor of 400 distinct packages, deliberately — a walk that saw
 * only direct dependencies would otherwise report a clean tree over 94% of which
 * it never looked. No fixture can clear that floor, and lowering it to make one
 * fit would disarm the check these tests exist to protect. So the READER is
 * proven by its own floor and by the real-tree runs (step 3.2f in a scaffold,
 * step 4.4d in nightale); the ASSERTION is proven here, against subtrees written
 * out by hand, which is the only way the two-copy cases are constructible at all.
 *
 * SCOPED TO THE MOBILE IMPORTER'S SUBTREE, and the last `it()` is the reason.
 * Workspace-wide the assertion is red out of the box in any frontend+mobile
 * workspace — mobile resolves `react` 19.2.3 through `catalog:expo` and the
 * frontend 19.2.8 through the default catalog — and that is not a bug: an Astro
 * bundle and a Hermes bundle are separate runtimes that never share a React
 * instance, and the hazard the assertion names (an invalid hook call, two native
 * module registries) lives inside ONE runtime.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  GateDidNotRun,
  singletonFindings,
  staleExclusions,
  unexercisedExclusions,
  type DerivedTree,
  type Exclusion,
  type Subtree,
  deriveExpoOwned,
} from '../templates/components/mobile/tools/expo-catalog.mjs';

/* -------------------------------------------------------------------------- */
/* The fixture                                                                 */
/* -------------------------------------------------------------------------- */

const EXPO_VERSION = '57.0.12';

const BUNDLED: Record<string, string> = {
  'react-native': '0.86.2',
  '@shopify/react-native-skia': '2.6.2',
};

const DECLARED: Record<string, string> = {
  expo: 'catalog:expo',
  react: 'catalog:expo',
  'react-native': 'catalog:expo',
  '@shopify/react-native-skia': 'catalog:expo',
  '@types/react': 'catalog:',
};

/**
 * The installed manifests. `react-native` pins `scheduler` and `react` exactly,
 * and `@shopify/react-native-skia` pins `react-reconciler` exactly, which pins a
 * DIFFERENT `scheduler` — so both land in the R4 fixpoint and the assertion has
 * something real to range over.
 */
const INSTALLED: Record<string, Record<string, unknown>> = {
  expo: { name: 'expo', version: EXPO_VERSION },
  'react-native': {
    name: 'react-native',
    version: '0.86.2',
    dependencies: { scheduler: '0.27.0', react: '19.2.3' },
  },
  '@shopify/react-native-skia': {
    name: '@shopify/react-native-skia',
    version: '2.6.2',
    dependencies: { 'react-reconciler': '0.31.0' },
  },
  'react-reconciler': {
    name: 'react-reconciler',
    version: '0.31.0',
    dependencies: { scheduler: '0.25.0' },
  },
  react: { name: 'react', version: '19.2.3' },
  scheduler: { name: 'scheduler', version: '0.27.0' },
};

const roots: string[] = [];

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** The derived tree the assertion ranges over — the real R1–R5 fixpoint. */
function makeTree(): DerivedTree {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gco-mobile-singletons-'));
  roots.push(root);
  const mobileDir = path.join(root, 'mobile', 'app');
  writeJson(path.join(mobileDir, 'package.json'), {
    name: '@mobile/app',
    version: '0.0.1',
    dependencies: DECLARED,
  });
  for (const [name, manifest] of Object.entries(INSTALLED)) {
    writeJson(path.join(mobileDir, 'node_modules', name, 'package.json'), manifest);
  }
  writeJson(path.join(mobileDir, 'node_modules', 'expo', 'bundledNativeModules.json'), BUNDLED);
  return deriveExpoOwned({ mobileDir });
}

/** A subtree written out by hand: name → version → provenance. */
function subtreeOf(copies: Record<string, Record<string, string>>): Subtree {
  return new Map(
    Object.entries(copies).map(([name, versions]) => [
      name,
      new Map(Object.entries(versions).map(([version, via]) => [version, { via }])),
    ]),
  );
}

/** One copy of everything the fixpoint reaches — the clean control. */
const CLEAN = subtreeOf({
  expo: { [EXPO_VERSION]: '@mobile/app' },
  react: { '19.2.3': 'react-native@0.86.2' },
  'react-native': { '0.86.2': '@mobile/app' },
  scheduler: { '0.27.0': 'react-native@0.86.2' },
  'react-reconciler': { '0.31.0': '@shopify/react-native-skia@2.6.2' },
  '@shopify/react-native-skia': { '2.6.2': '@mobile/app' },
});

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/* -------------------------------------------------------------------------- */

describe('the asserted set is derived, not listed', () => {
  it('reaches scheduler and react-reconciler — neither is in the old hand list of five', () => {
    const tree = makeTree();
    expect(tree.members.get('scheduler')?.rule).toBe('R4');
    expect(tree.members.get('react-reconciler')?.rule).toBe('R4');
    expect(tree.members.get('react')?.rule).toBe('R4');
  });

  it('passes on a subtree with one copy of every member — the control', () => {
    expect(singletonFindings({ tree: makeTree(), subtree: CLEAN, exclusions: [] })).toEqual([]);
  });
});

describe('it fires on a duplicated member', () => {
  it('reports two react copies, quoting the derivation reason and both provenances', () => {
    const subtree = subtreeOf({
      ...Object.fromEntries(
        [...CLEAN].map(([name, versions]) => [
          name,
          Object.fromEntries([...versions].map(([v, { via }]) => [v, via])),
        ]),
      ),
      react: { '19.2.3': 'react-native@0.86.2', '19.2.8': '@mobile/app' },
    });

    const result = singletonFindings({ tree: makeTree(), subtree, exclusions: [] });
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('react is Expo-owned (R4:');
    expect(result[0]).toContain('resolves to 2 versions inside the mobile subtree');
    expect(result[0]).toContain('19.2.3 (via react-native@0.86.2)');
    expect(result[0]).toContain('19.2.8 (via @mobile/app)');
  });

  it("reports nightale's real two scheduler copies — the case the hand list passed", () => {
    // `@shopify/react-native-skia@2.6.2 → react-reconciler@0.31.0 →
    // scheduler@0.25.0` alongside `react-native@0.86.2`'s exact `0.27.0`. The
    // hand-listed gate named neither package, so it reported a clean tree over a
    // real duplication. Step 4.4d must dedupe this or record it as a justified
    // exclusion with an expiry BEFORE wiring the gate into nightale — a gate that
    // is red on arrival with no recorded decision is a gate that gets muted.
    const subtree = subtreeOf({
      ...Object.fromEntries(
        [...CLEAN].map(([name, versions]) => [
          name,
          Object.fromEntries([...versions].map(([v, { via }]) => [v, via])),
        ]),
      ),
      scheduler: {
        '0.25.0': 'react-reconciler@0.31.0',
        '0.27.0': 'react-native@0.86.2',
      },
    });

    const result = singletonFindings({ tree: makeTree(), subtree, exclusions: [] });
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('scheduler is Expo-owned (R4:');
    expect(result[0]).toContain('0.25.0 (via react-reconciler@0.31.0)');
    expect(result[0]).toContain('0.27.0 (via react-native@0.86.2)');
  });

  it('does not fire on a duplicate of a package the derivation does not reach', () => {
    // Scoped to `fixpoint ∩ subtree`: a free package resolving twice is not this
    // gate's business, and widening it would make the gate red for reasons that
    // have nothing to do with the runtime hazard it names.
    const subtree = subtreeOf({
      ...Object.fromEntries(
        [...CLEAN].map(([name, versions]) => [
          name,
          Object.fromEntries([...versions].map(([v, { via }]) => [v, via])),
        ]),
      ),
      jest: { '29.7.0': '@mobile/app', '30.0.0': 'jest-expo@57.0.4' },
    });
    expect(singletonFindings({ tree: makeTree(), subtree, exclusions: [] })).toEqual([]);
  });
});

describe('cross-runtime duplication is not this gate’s subject', () => {
  it('never sees the frontend copy, because the subtree is the mobile importer’s', () => {
    // The measured new-shape scaffold resolves `react` 19.2.3 for mobile and
    // 19.2.8 for the frontend. Nothing in this assertion reads the frontend's
    // subtree, so the pair is invisible here — which is the correct verdict, not
    // an oversight. The green observation on the real scaffold is 3.2f's.
    expect(singletonFindings({ tree: makeTree(), subtree: CLEAN, exclusions: [] })).toEqual([]);
    expect(CLEAN.get('react')?.size).toBe(1);
  });
});

describe('the exclusion list is bounded, justified, and policed', () => {
  const dupScheduler = subtreeOf({
    ...Object.fromEntries(
      [...CLEAN].map(([name, versions]) => [
        name,
        Object.fromEntries([...versions].map(([v, { via }]) => [v, via])),
      ]),
    ),
    scheduler: { '0.25.0': 'react-reconciler@0.31.0', '0.27.0': 'react-native@0.86.2' },
  });

  const live: Exclusion = {
    name: 'scheduler',
    reason: 'fixture: stands in for a real, recorded duplication',
    expiry: 'fixture: never — this entry exists only inside this test',
  };
  const stale: Exclusion = {
    name: 'react-reconciler',
    reason: 'fixture: resolves to one version, so this entry suppresses nothing',
    expiry: 'fixture: never — this entry exists only inside this test',
  };

  it('suppresses a recorded duplication and reports a stale entry beside it', () => {
    const tree = makeTree();
    const run = (exclusions: Exclusion[]): string[] =>
      singletonFindings({ tree, subtree: dupScheduler, exclusions, importers: [] });

    expect(run([live])).toEqual([]);
    expect(run([])).toHaveLength(1);

    const reported = staleExclusions({ run, exclusions: [live, stale], importers: [] });
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('react-reconciler');
    expect(reported[0]).toContain('suppresses nothing');
    expect(reported[0]).toContain('Its recorded expiry was:');
  });

  it('does not judge an entry whose workspace precondition does not hold, and says so', () => {
    // "Upstream converged, delete me" and "this workspace shape never creates the
    // collision" produce the same observation. Only the entry's own recorded
    // precondition tells them apart, so the conditional entry is reported as
    // unexercised rather than judged stale.
    const conditional: Exclusion = {
      name: 'react-reconciler',
      reason: 'fixture: the collision needs a frontend importer, which this workspace lacks',
      expiry: 'fixture: never — this entry exists only inside this test',
      requiresWorkspaceImporterUnder: 'frontend/',
    };
    const tree = makeTree();
    const run = (exclusions: Exclusion[]): string[] =>
      singletonFindings({ tree, subtree: dupScheduler, exclusions, importers: ['mobile/*'] });

    expect(staleExclusions({ run, exclusions: [conditional], importers: ['mobile/*'] })).toEqual([]);
    const inert = unexercisedExclusions({ exclusions: [conditional], importers: ['mobile/*'] });
    expect(inert).toHaveLength(1);
    expect(inert[0]).toContain('react-reconciler');
    expect(inert[0]).toContain('frontend/');
  });

  it('refuses to evaluate a conditional entry without the importer list', () => {
    // A could-not-run wearing a clean result is the failure `security-scanning.md`
    // §1 exists to forbid: omitting `importers` would silently disarm the entry in
    // both directions.
    const conditional: Exclusion = {
      name: 'scheduler',
      reason: 'fixture: carries a precondition',
      expiry: 'fixture: never',
      requiresWorkspaceImporterUnder: 'frontend/',
    };
    expect(() =>
      singletonFindings({
        tree: makeTree(),
        subtree: dupScheduler,
        exclusions: [conditional],
      }),
    ).toThrow(GateDidNotRun);
  });
});
