/** Types for `acceptance-changes.mjs`, which CI runs under plain `node`. */

export const CREATE_GCO_APP: string;
export const REQUIRED_IN_CLOSURE: string[];
export const RELEASE_MANIFEST: string;
export const CGA_RELEASE_BRANCH: string;
export const NIGHTLY_WORKFLOW: string;
export const RELEASE_FILES: string[];
export const RELEASE_PACKAGE_JSON: string;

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
  readonly parity: boolean;
  readonly files: FileClass[];
  readonly closure: string[];
  readonly reason: string;
}

export type GhApi = (apiPath: string) => unknown;

export interface Deps {
  readonly readWorkspace?: (root: string) => Workspace;
  readonly linkedPackageDirs?: (root: string) => string[];
  readonly ghApi?: GhApi;
}

export function fullRunArtifactName(tree: string): string;
export function git(cwd: string, args: readonly string[]): string;
export function changedFiles(cwd: string, headSha: string): string[];
export function nonReleaseFiles(root: string, files: readonly string[]): string[];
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
export function summary(decision: Decision): string;
