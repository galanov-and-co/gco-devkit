export interface SkipAllowEntry {
  /** Glob matched against the test's absolute module path. `*` spans `/`. */
  file: string;
  /** Glob matched against the test's `fullName`. `*` spans `/`. */
  fullName: string;
}

export interface NoUnexpectedSkipsOptions {
  /** Skips permitted only when BOTH the `file` and `fullName` globs match. */
  allow?: SkipAllowEntry[];
}

/**
 * Vitest reporter that fails the run (via `process.exitCode = 1`) on any
 * skipped test whose module path and `fullName` are not matched by an allowlist
 * entry.
 *
 * `onTestRunEnd`'s parameter is intentionally typed `readonly unknown[]` rather
 * than vitest's `TestModule[]`: the workspace resolves more than one vitest
 * peer instance (one per `@types/node` version), so importing `TestModule` into
 * this shared declaration would bake in one instance's nominal type and clash
 * with a consumer built against another. The looser type stays structurally
 * assignable to every consumer's own `Reporter` while the runtime module reads
 * the real vitest shapes.
 */
export declare class NoUnexpectedSkips {
  constructor(options?: NoUnexpectedSkipsOptions);
  onTestRunEnd(testModules: readonly unknown[]): void;
}
