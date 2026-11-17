/**
 * Small helpers shared by more than one module and exposed by none.
 *
 * **Internal — not re-exported by `src/index.ts`.** The barrel is the package's
 * permanent public surface (contract §2), and a study importing `RunConfig`
 * from it has no business seeing the tool's own narrowing helpers. Modules here
 * import from this file; nothing re-exports what it takes.
 */

/**
 * Is `value` a plain object — something whose string keys can be read?
 *
 * Arrays are excluded deliberately. Both callers narrow untrusted input:
 * `config.ts` over a study's hand-written module namespace (contract §2), and
 * `endpoints.ts` over a request's `params` (§8). An array passes
 * `typeof value === 'object'` and would then be read by key, silently
 * succeeding on a shape neither section admits.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Is this failure "the path is not there", as opposed to "the path is there and
 * this process cannot read it"? Only the former may be read as an absent
 * artefact; everything else must rethrow, or a real fault presents as an empty
 * study and the work it hides is reported as never having happened.
 *
 * **`ENOENT` only — `ENOTDIR` is a real fault.** A study whose `out` is a
 * regular file is *broken*, not *fresh*, and treating it as fresh is the same
 * class of defect as swallowing `EACCES`: the tool would proceed as if nothing
 * had ever been written, on a study that may hold a whole sweep. The rule is
 * declared here, once, because both `output.ts`'s run enumeration and
 * `grades.ts`'s store read need it and two copies would be free to drift — they
 * did, and this is the ruling that settled it.
 */
export function isAbsent(error: unknown): boolean {
  return isRecord(error) && error['code'] === 'ENOENT';
}

/** What {@link assertFullWrite} is handed — an options object, per the three-parameter limit. */
export interface FullWriteAssertion {
  /** What `writeSync` returned. */
  written: number;
  /** What it was handed. */
  expected: number;
  /** The file it was writing, named in the message so the fault is findable. */
  file: string;
  /** One sentence on what a silent truncation would cost *this* file. */
  consequence: string;
}

/**
 * Asserts a write stored every byte it was given, and throws otherwise.
 *
 * POSIX permits `write(2)` to store fewer bytes than it was handed, and a short
 * write is **silent**: nothing in the file system reports it and neither JSONL
 * nor an image container carries a length prefix. Contract §6 fixes the
 * discipline for the manifest writer — "the write asserts the returned byte
 * count equals the buffer length and throws on a short write" — and §5's object
 * writer takes the same posture. Where a writer also fsyncs, the assertion runs
 * **before** the fsync, so the truncated bytes never reach a place a later read
 * would trust. Not every writer fsyncs: §6 requires only the byte-count
 * assertion of the manifest append, and this helper does not add a requirement
 * the contract did not fix.
 *
 * It is a plain `Error`, not a `MediaLabError`, and that is contract §1's
 * ruling: "A mid-run I/O fault is not an exit-3 condition. Exit 3 means
 * *refused to start*. A short write, a failed rename or a full disk during a
 * cell is recorded as that cell's `error` outcome (§9) and reaches the exit
 * status through §1's ordinary fold, which is exit 1." A `MediaLabError` here
 * would report the whole run as having refused to start on one bad write.
 *
 * The `consequence` sentence is the caller's, because what a truncation costs
 * differs per file: a truncated object keeps its magic bytes and clears §5's
 * size floor, so the cache would serve it forever; a truncated JSONL record is
 * skipped by every later lenient read, so the work in it is lost silently.
 */
export function assertFullWrite(options: FullWriteAssertion): void {
  if (options.written === options.expected) return;

  throw new Error(
    `short write to ${options.file}: stored ${String(options.written)} of ` +
      `${String(options.expected)} bytes. ${options.consequence}`,
  );
}

/**
 * An untrusted value as text for a diagnostic. Primitives read as `String()`
 * gives them; an object or array is shown as JSON, where `String()` would print
 * `[object Object]` and lose what the value held.
 */
export function shown(value: unknown): string {
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
}
