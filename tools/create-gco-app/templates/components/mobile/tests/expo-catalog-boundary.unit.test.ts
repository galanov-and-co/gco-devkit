/**
 * The catalog boundary — `catalog:expo` holds exactly what the pinned Expo SDK
 * decides, in both directions, with no membership list anywhere.
 *
 * This is the successor to `expo-coupled.ts`, and the reason it is a DERIVATION
 * rather than a list is that its predecessor was a list: a hand-maintained set of
 * "Expo-coupled" names rots silently, because the SDK's blessed set moves per
 * release with nothing to notice. `expo-eas-client` entered Expo's manifest
 * between 57.0.0 and 57.0.9. The rules are the artefact; the catalog is their
 * output. See `tools/expo-catalog.mjs` for R1–R5 and why R4's resolution root is
 * pinned to this package's directory.
 *
 * THREE ASSERTIONS, SCOPED TO THIS PACKAGE'S OWN `package.json` — it never reads
 * another importer's manifest, which is what stops the naive both-directions form
 * firing on a frontend's `react: catalog:`. An Astro bundle and a Hermes bundle
 * are separate runtimes that never share an instance.
 *
 *   [1] every derived member declared here is referenced as `catalog:expo` — and,
 *       for every derived member carrying a spec, the catalog's SPEC equals it
 *
 * THE SPEC HALF GRADES EVERY DERIVED MEMBER THAT HAS A SPEC — it defers to nothing
 * and skips nothing, including the members `bundledNativeModules.json` blesses. The
 * gate this file runs is scoped to THIS project, and in this project no other gate
 * versions them: gco-devkit's `bundled-natives.test.ts` holds the SCAFFOLDER'S catalog
 * source to the pinned SDK's manifest, which is why the catalog this project was born
 * with is correct — but it lives in devkit's `src/`, never in `templates/`, so it does
 * not ship here and it has nothing to say about a catalog that drifted after
 * generation. `expo-doctor` does not close the gap either: it grades RESOLVED versions,
 * so a stale tilde floor — `~57.0.6` where the pinned SDK now blesses `~57.0.10` —
 * resolves to a version satisfying both and passes exactly the drift this half exists
 * to catch. The one member with nothing to compare is `@expo/html-elements`: R5 fixes
 * membership by namespace and major rather than by a spec.
 *   [2] every `catalog:expo` reference is derivable — no member is asserted
 *   [3] every `catalogs.expo` key is declared here — no stale entries
 *
 * WHAT THE GATE IS, AND WHAT THIS FILE IS. The exit-code contract
 * (`security-scanning.md` §1: 0 pass, 1 fail, **2 could not run**) belongs to
 * `pnpm deps:expo-catalog:check`, which runs first in this package's
 * `quality:local`; Jest cannot express a third exit code. This file runs the same
 * engine for readable, per-assertion output in the suite everything else lives in.
 * There is one derivation, imported by both.
 */
import path from 'node:path';

import {
  BOUNDARY_EXCLUSIONS,
  boundaryFindings,
  deriveExpoOwned,
  GateDidNotRun,
  readCatalogExpo,
  staleExclusions,
  WORKSPACE_FILE,
  type DerivedTree,
  type Exclusion,
} from '../tools/expo-catalog.mjs';

const MOBILE_DIR = path.resolve(__dirname, '..');

/**
 * The derivation, run once. A `GateDidNotRun` here is a could-not-run — the CLI
 * turns it into exit 2, and this file must never let it read as a pass, so it is
 * re-raised with the message intact rather than swallowed into a skip.
 */
function derive(): DerivedTree {
  try {
    return deriveExpoOwned({ mobileDir: MOBILE_DIR });
  } catch (error) {
    if (error instanceof GateDidNotRun) {
      throw new Error(`the catalog boundary DID NOT RUN — ${error.message}`);
    }
    throw error;
  }
}

const tree = derive();
const catalogExpo = readCatalogExpo({ workspaceFile: WORKSPACE_FILE });

describe('the derivation is anchored to the installed SDK, not to a list', () => {
  it('reads the expo resolved from this package, and its manifest', () => {
    // Non-vacuity. Every assertion below ranges over `tree.members`; a derivation
    // that reached nothing would satisfy all three of them silently. The floors
    // sit well under the figures a freshly scaffolded app measures (161 members,
    // 123 blessed keys) and well over zero, so ordinary SDK churn does not trip
    // them.
    expect(tree.expoVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(tree.bundledKeys.size).toBeGreaterThan(100);
    expect(tree.members.size).toBeGreaterThan(120);
  });

  it('derives exactly the members this package declares, and no free package', () => {
    // The rules are checked by their OUTPUT on the packages whose ownership is
    // known, in both directions at once: every Expo-owned name below is reached,
    // and none of the seven free ones (`eslint`, `@eslint/js`, `jest`,
    // `@types/jest`, `@types/react`, `@testing-library/react-native`,
    // `@react-native/jest-preset`) is. A rule loosened until the tree fits fails
    // here rather than quietly widening `catalog:expo`. Add a dependency to this
    // app and this list moves — the derivation is a function of (pinned SDK ×
    // installed tree), not of the SDK alone, and a new member appearing here is
    // the derivation working rather than a defect.
    const declaredMembers = Object.keys(tree.declared)
      .filter((name) => tree.members.has(name))
      .sort();
    expect(declaredMembers).toEqual([
      '@expo/html-elements',
      '@sentry/cli',
      '@sentry/react-native',
      'babel-preset-expo',
      'eslint-config-expo',
      'expo',
      'expo-constants',
      'expo-file-system',
      'expo-linking',
      'expo-localization',
      'expo-router',
      'expo-splash-screen',
      'expo-status-bar',
      'expo-system-ui',
      'expo-updates',
      'jest-expo',
      'react',
      'react-dom',
      'react-native',
      'react-native-reanimated',
      'react-native-safe-area-context',
      'react-native-screens',
      'react-native-svg',
      'react-native-web',
      'react-native-worklets',
      'react-test-renderer',
    ]);
  });

  it('reaches each of the five rules, so none of them is dead code', () => {
    // A rule that stopped matching would take its members out of `catalog:expo`
    // with assertion [2] then demanding they LEAVE the frozen catalog — the
    // failure mode `@expo/html-elements` hits at the 57 → 58 major bump. Named
    // here so a silently-dead rule is visible as itself.
    const ruleOf = (name: string) => tree.members.get(name)?.rule;
    expect(ruleOf('expo')).toBe('R1');
    expect(ruleOf('expo-router')).toBe('R2');
    expect(ruleOf('babel-preset-expo')).toBe('R3');
    expect(ruleOf('react-test-renderer')).toBe('R4');
    expect(ruleOf('@expo/html-elements')).toBe('R5');
  });

  it('reads only NON-OPTIONAL exact requirements in R4', () => {
    // `react-native@0.86.2` peers `@react-native/jest-preset` at exactly `0.86.2`
    // and then marks it optional. An optional peer states a compatibility fact
    // about a package that may not be present at all, so reading it as
    // version-fixing derives a constraint binding nothing — and it would drag
    // `@react-native/jest-preset` into the frozen catalog, whose real owner is
    // `jest-expo`'s CARET peer. Its absence here is the corrected rule, measured.
    expect(tree.members.has('@react-native/jest-preset')).toBe(false);
  });
});

describe('the catalogs.expo block is read without a YAML dependency', () => {
  it('reads a plausible block — key count and spec shape', () => {
    // `tools/expo-catalog.mjs` reads `catalogs.expo` WITHOUT a YAML parser,
    // because a gate that cannot start until its own parser is installed cannot
    // report "could not run" in the tree where that matters most — an app whose
    // install is broken. That hand reader is the thing most worth keeping honest,
    // and the strong form of the check is a differential one against a real
    // parser. This project has no YAML parser to run it against, and adding one
    // as a devDependency for a single assertion is the wrong trade — so the
    // differential lives in gco-devkit, which does have one, and runs against
    // this same reader over the catalog source the scaffolder renders from.
    //
    // What is checkable here is that the reader produced something of the right
    // SHAPE rather than something it mis-parsed into a plausible-looking empty:
    // the block is not empty, every key is a package name, and every value is a
    // version specifier. A reader that silently skipped rows would still satisfy
    // the assertions above, which range only over what it returned.
    expect(Object.keys(catalogExpo).length).toBeGreaterThan(20);
    for (const [name, spec] of Object.entries(catalogExpo)) {
      expect([name, /^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9.-]*$/.test(name)]).toEqual([name, true]);
      expect([name, /^[~^]?\d+\.\d+\.\d+/.test(spec)]).toEqual([name, true]);
    }
  });
});

describe('the catalog boundary holds in both directions', () => {
  it('[1][2][3] — reports nothing', () => {
    // One assertion over all three directions, reported as the full list rather
    // than one at a time: an SDK bump moves many rows at once and the useful
    // output is all of them. Each message quotes the rule and the parent that
    // derived the member, so the fix is legible from the failure alone.
    expect(boundaryFindings({ tree, catalogExpo })).toEqual([]);
  });

  it('carries an EMPTY exclusion list, which is the state this design ships in', () => {
    // R4 over-reaches — it also reaches `@sentry/core`, `scheduler`, `xml2js`,
    // `react-refresh` and several more — but the assertions range only over what
    // this package DECLARES, and it declares none of them. The first entry anyone
    // adds will be the first, and will be visible as such. Asserted as a value,
    // not as a length: an entry that appeared with an empty name would satisfy a
    // count check.
    expect(BOUNDARY_EXCLUSIONS).toEqual([]);
  });

  it('polices its own exclusion list — a suppression that suppresses nothing fails', () => {
    // The retirement checker every suppression owes (`security-scanning.md` §6).
    // `check-stale-overrides` cannot do this job, and its scope is narrower than
    // it is often described as: it reads the ROOT `package.json`'s
    // `pnpm.overrides` and only the `>=x.y.z` specifiers there. It opens neither
    // this file nor `pnpm-workspace.yaml`. The authority here is the derivation
    // itself — re-run without the entry, and an unchanged result means the entry
    // is dead.
    expect(
      staleExclusions({
        exclusions: BOUNDARY_EXCLUSIONS,
        run: (exclusions: Exclusion[]) => boundaryFindings({ tree, catalogExpo, exclusions }),
      }),
    ).toEqual([]);
  });
});
