/** Types for `acceptance-changes.mjs`, which CI runs under plain `node`. */

import type { ScaffoldList, Selection } from '../acceptance/selection.ts';

export const CREATE_GCO_APP: string;
export const REQUIRED_IN_CLOSURE: string[];
export const RELEASE_MANIFEST: string;
export const ROOT_LOCKFILE: string;
export const RELEASE_BRANCH_PREFIX: string;
export const CGA_RELEASE_BRANCH: string;
export const RELEASE_CONFIG: string;
export const NIGHTLY_WORKFLOW: string;

export interface Workspace {
  /** Every workspace package directory, relative to the root; `.` is the root importer. */
  readonly packages: string[];
  /** create-gco-app's dependency closure. */
  readonly closure: string[];
}

export interface FileClass {
  readonly file: string;
  readonly run: boolean;
  readonly runReason: string | undefined;
  readonly skip: boolean;
  readonly skipReason: string | undefined;
}

export interface Decision {
  readonly event: string;
  readonly run: boolean;
  readonly visual: boolean;
  readonly hermes: boolean;
  /** The selected acceptance files, package-relative; empty when the path rule, a release pull request or a green nightly skips the suite. */
  readonly selected: string[];
  /** The selected files no CI job runs (`LOCAL_FILES`), which a person runs locally; a subset of `selected`. */
  readonly local: string[];
  readonly parity: boolean;
  readonly files: FileClass[];
  readonly closure: string[];
  /** The selection with each file's rule, on a pull request the path rule lets through. */
  readonly selection: Selection | undefined;
  /** The package directories the templates link (`linkedPackageDirs`); empty when no pull request was read. */
  readonly linked: string[];
  readonly reason: string;
}

export type GhApi = (apiPath: string) => unknown;

export interface Deps {
  readonly readWorkspace?: (root: string) => Workspace;
  readonly linkedPackageDirs?: (root: string) => string[];
  readonly ghApi?: GhApi;
  /** The acceptance files on disk, package-relative (default: `suiteFiles()`). */
  readonly suiteFiles?: () => string[];
  /** The devkit packages the harness links (`devkitPackageNames`); without it a catalog change selects everything. */
  readonly devkitPackages?: readonly string[] | undefined;
}

export function fullRunArtifactName(tree: string): string;
export function git(cwd: string, args: readonly string[]): string;
export function scaffoldListAt(root: string, rev: string): ScaffoldList;
export function catalogAt(root: string, rev: string): string | undefined;
export function devkitPackageNames(root: string): Promise<string[]>;
export function changedFiles(cwd: string, headSha: string): string[];
export function releaseFiles(dir: string): string[];
export function nonReleaseFiles(root: string, files: readonly string[], dir: string): string[];
export function releaseComponent(root: string, headRef: string | undefined): { component: string; dir: string } | undefined;
export function pnpmPackageDirs(root: string, filterArgs: readonly string[]): string[];
export function readWorkspace(root: string): Workspace;
export function templatePackageNames(root: string): string[];
export function linkedPackageDirs(root: string): string[];
export function classify(file: string, workspace: Workspace & { readonly linked: string[] }): FileClass;
export function checkClosure(closure: readonly string[]): void;
export function greenFullRunExists(
  tree: string,
  ghApi: GhApi,
  repository: string | undefined,
  only?: { readonly workflowPath?: string; readonly headSha?: string },
): { runId: number; url: string } | undefined;
export function githubApi(apiPath: string, env?: Readonly<Record<string, string | undefined>>): unknown;
export function decide(root: string, env: Readonly<Record<string, string | undefined>>, deps?: Deps): Decision;
export function flagsFor(selected: readonly string[]): {
  run: boolean;
  visual: boolean;
  hermes: boolean;
  selected: string[];
  local: string[];
};
export function localLines(decision: Decision): string[];
export function localAnnotation(decision: Decision): string;
export function summary(decision: Decision): string;
export function stepLog(decision: Decision): string;
