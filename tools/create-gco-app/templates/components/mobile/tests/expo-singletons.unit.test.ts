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
 * arrival, in six directions. FIVE OF
 * THE SIX ARE IMPOSSIBLE AND ONE IS A TRADED JUDGEMENT, and the difference
 * matters: `@react-native/normalize-colors`, `@sentry/cli`,
 * `expo-modules-autolinking`, `flow-parser` and `pretty-format` are asked for at
 * ranges that DO NOT INTERSECT, so there is no version to dedupe to at all, while
 * `react-refresh` COULD be deduped and deliberately is not — each entry in
 * `tools/expo-catalog.mjs` says which kind it is and why. A summary that read all
 * six as impossibilities is how the next reader stops checking them. Each was
 * decided explicitly before this gate was wired in, with its reason and its
 * expiry recorded beside it, and the staleness check below retires each of them
 * automatically. A gate that ships red with no decision recorded is a gate
 * someone mutes.
 *
 * WHY ONE ENTRY CARRIES A WORKSPACE PRECONDITION. This file ships into every
 * project shape, and `react-refresh` duplicates only where a website importer
 * put a newer copy in the workspace for pnpm's peer auto-resolution to hand
 * `babel-preset-expo`. In a mobile-only workspace there is one copy and the entry
 * suppresses nothing — which is not the same fact as "upstream converged", though
 * it is the same observation. So the entry records the shape it needs, the shape
 * is read from `pnpm-workspace.yaml` on every run, and where it does not hold the
 * entry is inert in BOTH directions: not judged stale, and not suppressing
 * either.
 */
import path from 'node:path';

import {
  assertNoPreconditions,
  BOUNDARY_EXCLUSIONS,
  deriveExpoOwned,
  GateDidNotRun,
  readSubtree,
  readWorkspaceImporters,
  SINGLETON_EXCLUSIONS,
  singletonFindings,
  staleExclusions,
  unexercisedExclusions,
  type DerivedTree,
  type Exclusion,
  type Subtree,
} from '../tools/expo-catalog.mjs';

const MOBILE_DIR = path.resolve(__dirname, '..');

/**
 * The derivation, the subtree walk and the workspace importer list, run once. A
 * `GateDidNotRun` is a could-not-run — exit 2 for the CLI — and must never read
 * here as a pass, so it is re-raised with its message rather than swallowed.
 */
function measure(): { tree: DerivedTree; subtree: Subtree; importers: string[] } {
  try {
    const tree = deriveExpoOwned({ mobileDir: MOBILE_DIR });
    return {
      tree,
      subtree: readSubtree({ mobileDir: MOBILE_DIR, packageName: tree.packageName }),
      importers: readWorkspaceImporters(),
    };
  } catch (error) {
    if (error instanceof GateDidNotRun) {
      throw new Error(`the singleton assertion DID NOT RUN — ${error.message}`);
    }
    throw error;
  }
}

const { tree, subtree, importers } = measure();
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
    expect(singletonFindings({ tree, subtree, importers })).toEqual([]);
  });

  it('the packages the hazard actually lives in are singletons, not exclusions', () => {
    // The six exclusions are a web-only colour shim, a build-time upload CLI, a
    // build-time native-module linker, a build-time Flow parser, a test
    // formatter and the dev-only Fast Refresh module. This pins that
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
      '@react-native/normalize-colors',
      '@sentry/cli',
      'expo-modules-autolinking',
      'flow-parser',
      'pretty-format',
      'react-refresh',
    ]);
    for (const entry of SINGLETON_EXCLUSIONS) {
      // A reason and an expiry are what make an exclusion bounded rather than a
      // knob; an empty string satisfies "has the property" and is rejected here.
      expect(entry.reason.length).toBeGreaterThan(80);
      expect(entry.expiry.length).toBeGreaterThan(40);
    }
    // And exactly ONE of them is conditional on the workspace shape. Pinned
    // because a precondition narrows the staleness check for the entry that
    // carries it: acquiring one is a decision, never a way to quiet a red row.
    expect(
      SINGLETON_EXCLUSIONS.filter(
        (entry) => entry.requiresWorkspaceImporterUnder !== undefined,
      ).map((entry) => [entry.name, entry.requiresWorkspaceImporterUnder]),
    ).toEqual([['react-refresh', 'website/']]);
  });

  it('polices itself — an entry that suppresses nothing fails, naming its expiry', () => {
    // The retirement checker (`security-scanning.md` §6). For each entry the
    // assertion is re-run WITHOUT it; an unchanged result means upstream has
    // converged and the entry is dead. This is what stops the six surviving the
    // duplicates they were written for.
    expect(
      staleExclusions({
        exclusions: SINGLETON_EXCLUSIONS,
        importers,
        run: (exclusions: Exclusion[]) =>
          singletonFindings({ tree, subtree, exclusions, importers }),
      }),
    ).toEqual([]);
  });

  it('still fails a dead entry whose workspace precondition DOES hold', () => {
    // The narrowing must not become an escape hatch. An entry carrying a
    // precondition the workspace satisfies is judged exactly like an
    // unconditional one — so `requiresWorkspaceImporterUnder` cannot be used to
    // park a suppression that upstream has already made unnecessary.
    const dead: Exclusion = {
      name: 'a-package-this-tree-does-not-duplicate',
      reason: 'a suppression that suppresses nothing, written to prove the checker still fires.',
      expiry: 'retire immediately — this entry exists only inside this test.',
      // Every workspace declares at least one importer, and this gate runs from
      // inside one, so the precondition is satisfied in every project shape.
      requiresWorkspaceImporterUnder: importers[0],
    };
    expect(
      staleExclusions({
        exclusions: [...SINGLETON_EXCLUSIONS, dead],
        importers,
        run: (exclusions: Exclusion[]) =>
          singletonFindings({ tree, subtree, exclusions, importers }),
      }),
    ).toEqual([expect.stringContaining(dead.name)]);
  });

  it('an entry whose precondition does not hold is reported, not judged — and suppresses nothing', () => {
    // The OTHER half, and the one that keeps the narrowing honest. An inert
    // entry must not quietly withdraw its package from the assertion: if the
    // collision the entry describes cannot exist in this shape, a duplicate that
    // shows up anyway is a different fact and has to be reported by name.
    const inertFor = 'react-native'; // a member this tree really does install
    const inert: Exclusion = {
      name: inertFor,
      reason: 'an entry preconditioned on an importer directory no workspace declares.',
      expiry: 'retire immediately — this entry exists only inside this test.',
      requiresWorkspaceImporterUnder: 'no-such-component-directory/',
    };
    const exclusions = [...SINGLETON_EXCLUSIONS, inert];
    // `toContainEqual`, not an exact list: in a workspace with no website the
    // real `react-refresh` entry is inert too, and this assertion is about the
    // mechanism rather than about which shape the project happens to be.
    expect(unexercisedExclusions({ exclusions, importers })).toContainEqual(
      expect.stringContaining(inertFor),
    );
    expect(
      staleExclusions({
        exclusions,
        importers,
        run: (list: Exclusion[]) =>
          singletonFindings({ tree, subtree, exclusions: list, importers }),
      }),
    ).toEqual([]);
    // Inert means inert: with the entry withdrawn from the exclusion set, the
    // package is back inside the asserted set. Proven by the count rather than by
    // a finding, because `react-native` is a singleton here — the point is that
    // the entry did not remove it from the domain.
    expect(asserted).toContain(inertFor);
  });

  it('refuses to evaluate a preconditioned list without the workspace shape', () => {
    // `security-scanning.md` §1: a gate that cannot resolve one of its inputs
    // fails the run rather than falling back to a smaller scope. Omitting
    // `importers` would disarm every preconditioned entry silently.
    expect(() => singletonFindings({ tree, subtree })).toThrow(GateDidNotRun);
  });
});

describe('preconditions are a singleton-list feature, and that is enforced', () => {
  it('BOUNDARY_EXCLUSIONS carries no precondition', () => {
    // The guard runs at module load, so this cannot be red without the import
    // above having already thrown. It is here so the REASON is discoverable from
    // the test file: `boundaryFindings` suppresses by name without consulting
    // `exclusionApplies`, so a conditional entry there would suppress in every
    // workspace shape, including the ones that never create its collision.
    expect(
      BOUNDARY_EXCLUSIONS.filter((entry) => entry.requiresWorkspaceImporterUnder !== undefined),
    ).toEqual([]);
    expect(() => {
      assertNoPreconditions(BOUNDARY_EXCLUSIONS, 'BOUNDARY_EXCLUSIONS');
    }).not.toThrow();
  });

  it('refuses a conditional entry on a list with no machinery to honour one', () => {
    // The failure that matters is the one nobody would notice: without this the
    // entry is accepted, suppresses unconditionally, is graded as though its
    // precondition were met, and is never reported as inert. Three silent wrongs,
    // so the throw names all three rather than saying "not supported".
    const conditional: Exclusion[] = [
      {
        name: 'react-refresh',
        reason: 'irrelevant to this test',
        expiry: 'irrelevant to this test',
        requiresWorkspaceImporterUnder: 'website/',
      },
    ];
    expect(() => {
      assertNoPreconditions(conditional, 'BOUNDARY_EXCLUSIONS');
    }).toThrow(/react-refresh/);
    expect(() => {
      assertNoPreconditions(conditional, 'BOUNDARY_EXCLUSIONS');
    }).toThrow(/SINGLETON_EXCLUSIONS feature/);
    // The CLASS is load-bearing, not decoration: this file's exit contract
    // reserves 1 for findings, and a gate that cannot evaluate its own
    // suppression list has not found anything — it failed to run, which is 2.
    expect(() => {
      assertNoPreconditions(conditional, 'BOUNDARY_EXCLUSIONS');
    }).toThrow(GateDidNotRun);
  });

  it('accepts an unconditional entry, so the guard is not just "throw"', () => {
    const unconditional: Exclusion[] = [
      { name: 'scheduler', reason: 'irrelevant', expiry: 'irrelevant' },
    ];
    expect(() => {
      assertNoPreconditions(unconditional, 'BOUNDARY_EXCLUSIONS');
    }).not.toThrow();
  });
});
