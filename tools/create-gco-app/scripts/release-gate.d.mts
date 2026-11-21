/** Types for `release-gate.mjs`, which CI runs under plain `node`. */

export const CONTEXT: string;
export const RELEASE_PREFIX: string;
export const COMPONENT: string;
export const RELEASE_BRANCH: string;
export const CATALOG_PATH: string;
export const RELEASE_CONFIG_PATH: string;
export const DESCRIPTION_LIMIT: number;

export interface WorkspacePackage {
  readonly version: string;
  /** The package's directory, relative to the repository root. */
  readonly dir: string;
}

export function firstPartyCatalog(text: string): [name: string, spec: string][];
export function reasons(input: {
  catalog: readonly (readonly [name: string, spec: string])[];
  workspace: ReadonlyMap<string, WorkspacePackage>;
  components: ReadonlyMap<string, string>;
  libraryReleases: readonly string[];
}): string[];
export function statusDescription(text: string): string;

export interface Deps {
  gh(args: string[]): string;
  git(args: string[]): string;
  env: Record<string, string | undefined>;
  log(line: string): void;
}
export function decide(args: string[], deps: Deps): number;
