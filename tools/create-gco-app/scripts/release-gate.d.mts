/** Types for `release-gate.mjs`, which CI runs under plain `node`. */

export const CONTEXT: string;
export const RELEASE_PREFIX: string;
export const COMPONENT: string;
export const RELEASE_BRANCH: string;
export const CATALOG_PATH: string;
export const RELEASE_CONFIG_PATH: string;
export const DESCRIPTION_LIMIT: number;
/** The workflow file whose latest run on the release PR `decide` reads. */
export const CI_WORKFLOW_FILE: string;
/** The display names of the jobs and steps `decide` finds in that run; one not found is a refusal. */
export const CANARY_JOB: string;
export const LINK_STEP: string;
export const CLI_E2E_JOB: string;
export const EVIDENCE_STEP: string;
/** How many of the release branch's newest runs `decide` reads to find the newest one from this repository. */
export const RUNS_PAGE: number;
/** The directory whose tree at the run's merge base must equal `origin/main`'s. */
export const SCAFFOLDER_DIR: string;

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
