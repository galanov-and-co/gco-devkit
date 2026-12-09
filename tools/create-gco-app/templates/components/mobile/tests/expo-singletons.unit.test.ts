/**
 * One derived member, one copy — inside the mobile importer's own resolution
 * subtree.
 *
 * WHY THE ASSERTED SET IS DERIVED AND NOT LISTED. A hand list of five (`react`,
 * `react-dom`, `react-native`, `react-native-reanimated`, `react-native-worklets`)
 * was proposed and is wrong for the same reason a membership list is wrong, and
 * wrong demonstrably rather than theoretically: this tree already carries two
 * `scheduler` copies, and `scheduler` is in the R4 fixpoint. The hand-listed gate
 * passes green while the thing it protects is broken. The asserted set here is
 * `R1–R5 fixpoint ∩ subtree` — the same authority as catalog membership.
 *
 * WHY IT IS SCOPED TO THE MOBILE SUBTREE. The hazard — an invalid hook call, two
 * native module registries — is a WITHIN-ONE-RUNTIME hazard. Workspace-wide the
 * assertion is red out of the box in any website+mobile workspace and correctly
 * so: mobile resolves `react` at the SDK's pin and a website at its own, and the
 * two bundles never share an instance.
 *
 * WHY THE EXCLUSION LIST IS NOT EMPTY. Deriving the set makes this tree red on
 * arrival, in six directions, and none of the six can be deduped:
 * `@expo/metro`, `@react-native/normalize-colors`, `@sentry/cli`,
 * `expo-modules-autolinking`, `flow-parser` and `pretty-format` are asked for at ranges that DO NOT
 * INTERSECT, so there is no version to dedupe to at all. Each was decided
 * explicitly before this gate was wired in, with its reason and its expiry
 * recorded beside it in `tools/expo-catalog.mjs`, and the staleness check below
 * retires each of them automatically. A gate that ships red with no decision
 * recorded is a gate someone mutes.
 */
import path from 'node:path';

import {
  deriveExpoOwned,
  GateDidNotRun,
  readSubtree,
  SINGLETON_EXCLUSIONS,
  singletonFindings,
  staleExclusions,
  type DerivedTree,
  type Exclusion,
  type Subtree,
} from '../tools/expo-catalog.mjs';

const MOBILE_DIR = path.resolve(__dirname, '..');

/**
 * The derivation and the subtree walk, run once. A
 * `GateDidNotRun` is a could-not-run — exit 2 for the CLI — and must never read
 * here as a pass, so it is re-raised with its message rather than swallowed.
 */
function measure(): { tree: DerivedTree; subtree: Subtree } {
  try {
    const tree = deriveExpoOwned({ mobileDir: MOBILE_DIR });
    return {
      tree,
      subtree: readSubtree({ mobileDir: MOBILE_DIR, packageName: tree.packageName }),
    };
  } catch (error) {
    if (error instanceof GateDidNotRun) {
      throw new Error(`the singleton assertion DID NOT RUN — ${error.message}`);
    }
    throw error;
  }
}

const { tree, subtree } = measure();
const asserted = [...tree.members.keys()].filter((name) => subtree.has(name));

describe('the subtree walk reaches the whole resolution graph, not the direct dependencies', () => {
  it('walks past the direct dependencies into the store', () => {
    // THE FAILURE MODE THIS PINS. pnpm's isolated layout puts a package's own
    // dependencies BESIDE it in `node_modules/.pnpm/<pkg>@<ver>/node_modules/`,
    // not inside it. A walk that assumes the flat layout and recurses into
    // `<pkg>/node_modules` alone terminates after one level, reports the direct
    // dependencies only, finds zero duplicates, and looks exactly like a clean
    // tree. The floors are far above that and far below the ~1120 distinct names
    // a freshly scaffolded app measures — 1123 mobile-only and 1124
    // website+mobile on published dependencies at 2026-08-22T07:49Z, and higher
    // again in a tree with devkit linked in. The floor is deliberately nowhere
    // near any of them: it separates a real walk from a one-level one, and is
    // not a pin on a graph size that moves with every dependency.
    expect(subtree.size).toBeGreaterThan(400);
    expect(asserted.length).toBeGreaterThan(50);
  });

  it('the packages that actually carry the hazard are in the asserted set', () => {
    // Not an alternative to deriving the set — a floor under it. If the
    // intersection ever stopped reaching these, the assertion below would pass
    // over a set that excludes every package whose duplication is dangerous.
    for (const name of [
      'react',
      'react-dom',
      'react-native',
      'react-native-reanimated',
      'react-native-worklets',
      'test-renderer',
      'expo',
    ]) {
      expect(asserted).toContain(name);
    }
  });
});

describe('every derived member installed under the mobile app resolves to one version', () => {
  it('reports nothing', () => {
    // Reported as the whole list: a bad dedupe moves several at once. Each message
    // quotes the derivation reason and the parent each copy arrived through.
    expect(singletonFindings({ tree, subtree })).toEqual([]);
  });

  it('the packages the hazard actually lives in are singletons, not exclusions', () => {
    // The six exclusions are a build-time bundler, a web-only colour shim, a
    // build-time upload CLI, a build-time native-module linker, a build-time Flow parser and a test
    // formatter. This pins that
    // none of them is `react`, a React renderer, or the scheduler behind one —
    // i.e. that the list has not drifted into covering the thing the gate exists
    // for. Asserted against the SUBTREE directly, so it holds even if an
    // exclusion were added for one of them.
    for (const name of [
      'react',
      'react-dom',
      'react-native',
      'react-native-worklets',
      'scheduler',
      'test-renderer',
    ]) {
      expect([name, [...(subtree.get(name)?.keys() ?? [])]]).toEqual([name, [expect.any(String)]]);
    }
  });
});

describe('the singleton exclusion list is bounded, justified and self-retiring', () => {
  it('names exactly the six measured on a fresh scaffold, each with a reason and an expiry', () => {
    // Pinned by NAME, so any entry beyond these is a deliberate act with a review attached
    // rather than a line someone adds to make a red gate green.
    expect(SINGLETON_EXCLUSIONS.map((entry) => entry.name)).toEqual([
      '@expo/metro',
      '@react-native/normalize-colors',
      '@sentry/cli',
      'expo-modules-autolinking',
      'flow-parser',
      'pretty-format',
    ]);
    for (const entry of SINGLETON_EXCLUSIONS) {
      // A reason and an expiry are what make an exclusion bounded rather than a
      // knob; an empty string satisfies "has the property" and is rejected here.
      expect(entry.reason.length).toBeGreaterThan(80);
      expect(entry.expiry.length).toBeGreaterThan(40);
    }
  });

  it('polices itself — an entry that suppresses nothing fails, naming its expiry', () => {
    // The retirement checker (`security-scanning.md` §6). For each entry the
    // assertion is re-run WITHOUT it; an unchanged result means upstream has
    // converged and the entry is dead. This is what stops the six surviving the
    // duplicates they were written for.
    expect(
      staleExclusions({
        exclusions: SINGLETON_EXCLUSIONS,
        run: (exclusions: Exclusion[]) => singletonFindings({ tree, subtree, exclusions }),
      }),
    ).toEqual([]);
  });

  it('fails a dead entry, naming it', () => {
    const dead: Exclusion = {
      name: 'a-package-this-tree-does-not-duplicate',
      reason: 'a suppression that suppresses nothing, written to prove the checker still fires.',
      expiry: 'retire immediately — this entry exists only inside this test.',
    };
    expect(
      staleExclusions({
        exclusions: [...SINGLETON_EXCLUSIONS, dead],
        run: (exclusions: Exclusion[]) => singletonFindings({ tree, subtree, exclusions }),
      }),
    ).toEqual([expect.stringContaining(dead.name)]);
  });
});
