/**
 * Types for `expo-catalog.mjs`.
 *
 * The engine is plain Node ESM on purpose — it owns the 0/1/2 exit contract
 * `security-scanning.md` §1 requires and must be runnable before anything is
 * built. Hand-declaring its surface here is what lets
 * `tests/expo-catalog-boundary.unit.test.ts` and `tests/expo-singletons.unit.test.ts`
 * hold it under the same `tsc --noEmit` everything else passes.
 */

/** Which derivation rule reached a member. */
export type DerivationRule = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';

export interface DerivedMember {
  rule: DerivationRule;
  /**
   * The version specifier the rule FIXES, or `null` for R5 — which fixes
   * membership by namespace and major and so has no spec to compare against.
   */
  spec: string | null;
  /** The sentence every failure message quotes, e.g. `pinned exactly (19.2.3) by …`. */
  reason: string;
}

export interface DerivedTree {
  /** The importer the assertions are scoped to, e.g. `@mobile/app`. */
  packageName: string;
  /** The version of the `expo` resolved from the mobile package's directory. */
  expoVersion: string;
  /** The keys of `bundledNativeModules.json` — R2's source, and the evidence it was read. */
  bundledKeys: Set<string>;
  /** `dependencies` + `devDependencies` of the mobile package, as written. */
  declared: Record<string, string>;
  /** The R1–R5 fixpoint. */
  members: Map<string, DerivedMember>;
}

/** Where a copy was first reached from, for the singleton failure message. */
export interface SubtreeCopy {
  via: string;
}

/** name → version → provenance, over the mobile importer's resolution subtree. */
export type Subtree = Map<string, Map<string, SubtreeCopy>>;

/**
 * A bounded, justified suppression. Both lists are policed by
 * {@link staleExclusions}: an entry that suppresses nothing fails the gate.
 */
export interface Exclusion {
  /** The package name the derivation reaches and this entry withdraws. */
  name: string;
  /** Why the derivation is wrong here, in enough detail to be checked. */
  reason: string;
  /** The external fact whose change makes this entry unnecessary. */
  expiry: string;
  /**
   * The workspace importer directory whose presence creates the collision this
   * entry excuses, e.g. `frontend/`. Omitted for an entry whose collision is a
   * property of this package's own dependency graph and therefore holds in every
   * workspace shape.
   *
   * Where it is present and the workspace declares no such importer the entry is
   * INERT: it suppresses nothing, and {@link staleExclusions} does not judge it —
   * "this shape never creates the collision" is not "upstream converged".
   * {@link unexercisedExclusions} reports it instead.
   *
   * SINGLETON_EXCLUSIONS ONLY, AND ENFORCED. This field is on the shared type for
   * convenience, but only the singleton half honours it: `boundaryFindings`
   * suppresses by name without consulting {@link exclusionApplies}, its staleness
   * re-run passes no importers, and {@link unexercisedExclusions} is never called
   * for that list. `assertNoPreconditions` throws at module load if a
   * BOUNDARY_EXCLUSIONS entry carries this, so the narrower claim holds rather
   * than being a convention.
   */
  requiresWorkspaceImporterUnder?: string;
}

export declare class GateDidNotRun extends Error {}

export declare const MOBILE_DIR: string;
export declare const WORKSPACE_FILE: string;
export declare const BOUNDARY_EXCLUSIONS: Exclusion[];
export declare const SINGLETON_EXCLUSIONS: Exclusion[];

export declare function resolvePackageJson(options: {
  name: string;
  fromDir: string;
}): string | null;

export declare function deriveExpoOwned(options?: { mobileDir?: string }): DerivedTree;

export declare function readSubtree(options?: {
  mobileDir?: string;
  packageName?: string;
}): Subtree;

export declare function readCatalogExpo(options?: {
  workspaceFile?: string;
}): Record<string, string>;

export declare function readWorkspaceImporters(options?: { workspaceFile?: string }): string[];

export declare function exclusionApplies(entry: Exclusion, importers: readonly string[]): boolean;

export declare function assertNoPreconditions(exclusions: Exclusion[], listName: string): void;

export declare function boundaryFindings(options: {
  tree: DerivedTree;
  catalogExpo: Record<string, string>;
  exclusions?: Exclusion[];
}): string[];

export declare function singletonFindings(options: {
  tree: DerivedTree;
  subtree: Subtree;
  exclusions?: Exclusion[];
  /**
   * The workspace's `packages:` list. REQUIRED whenever an exclusion carries
   * `requiresWorkspaceImporterUnder` — omitting it raises `GateDidNotRun`
   * rather than silently disarming the entry.
   */
  importers?: readonly string[];
}): string[];

export declare function staleExclusions(options: {
  run: (exclusions: Exclusion[]) => string[];
  exclusions: Exclusion[];
  importers?: readonly string[];
}): string[];

export declare function unexercisedExclusions(options: {
  exclusions: Exclusion[];
  importers?: readonly string[];
}): string[];
