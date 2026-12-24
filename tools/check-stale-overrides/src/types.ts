/**
 * Shared contracts for the staleness checker.
 *
 * Every side effect the checker performs — reading a file, rewriting one,
 * re-resolving the workspace, asking the registry what a package has published —
 * goes through {@link Io}. The verdict engine itself is pure, which is what makes
 * the four verdict paths (stale/needed override, stale/needed allowance) provable
 * by unit test rather than by a one-off shell observation.
 */

/** Outcome of a `pnpm install --lockfile-only` probe. */
export type ResolveOutcome =
  | { ok: true; resolutionPerformed: boolean }
  | { ok: false; stderr: string };

/**
 * Every side effect, in one injectable seam.
 *
 * `readFile` and `publishedVersions` THROW on failure rather than returning a
 * sentinel: the checker fails closed, and a swallowed read error is exactly the
 * vacuous pass this rewrite exists to remove.
 */
export interface Io {
  exists(filePath: string): boolean;
  readFile(filePath: string): string;
  writeFile(filePath: string, content: string): void;
  copyFile(from: string, to: string): void;
  removeFile(filePath: string): void;
  /** Re-resolve the workspace; isolate modules for a scrubbed peer probe. */
  resolve(cwd: string, peerProbe?: boolean): ResolveOutcome;
  /** Every version the registry has published for `packageName`. */
  publishedVersions(packageName: string): string[];
  log(line: string): void;
}

export interface CheckOptions {
  /** Rewrite `pnpm-workspace.yaml`, dropping the entries proven stale. */
  apply: boolean;
  /**
   * Skip the Renovate half instead of reaching the registry. The skip is
   * printed; it is never silent.
   */
  skipRegistry: boolean;
}

/** How an entry came out. `SKIPPED` is a visible non-verdict, never a pass. */
export type Verdict = 'STALE' | 'NOT USED' | 'NEEDED' | 'SKIPPED' | 'ERROR';

export interface EntryResult {
  /** The literal key as written in the source file. */
  key: string;
  /** The specifier / allowed range as written. */
  specifier: string;
  verdict: Verdict;
  /** One line explaining the verdict. Always present, including for SKIPPED. */
  detail: string;
  /**
   * Set only on a SKIPPED entry with nothing left to look at. Either the probe
   * ran, the lockfiles were read, and the verdict was withheld for the reason
   * in `detail` (a cap or hold-down, or an edge the lockfile cannot decide), or
   * the specifier is `catalog:`, whose version the catalog holds. Any other
   * skip before any look (a non-semver specifier, an unparseable key, a
   * disarmed peer check, `--skip-registry`) never carries it.
   */
  withheld?: true;
}

export interface SectionResult {
  /** Human name of the source, e.g. "pnpm-workspace.yaml → overrides". */
  title: string;
  /**
   * True when this section actually reached a verdict for at least one entry.
   * A section that skipped everything did not check anything. A run where no
   * section checked anything exits 2 unless every section is `empty` or holds
   * only `withheld` entries.
   */
  checked: boolean;
  /**
   * True only when the source was READ successfully and contains nothing to
   * judge — no key, or the key present and empty. It is the difference between
   * "this project declares no override" (a fact, and a pass) and "an override
   * exists but could not be judged" (a non-verdict, and an exit 2). A section
   * that skipped, errored, or left any entry unjudged is never `empty`.
   */
  empty?: boolean;
  /** Section-level note printed above the entries (a skip reason, usually). */
  note?: string;
  entries: EntryResult[];
}

export interface CheckReport {
  sections: SectionResult[];
  /** Hard errors: fail-closed conditions and misplaced configuration. */
  errors: string[];
  /** Non-fatal findings that must still be read out loud, e.g. an empty pass. */
  notes: string[];
  /** Keys the `--apply` rewrite may drop, by source. */
  removable: { overrides: string[]; allowedVersions: string[] };
}
