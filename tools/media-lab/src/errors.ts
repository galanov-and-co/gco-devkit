/**
 * The named-exit mechanism.
 *
 * Library modules never call `process.exit`: they throw a `MediaLabError`
 * carrying the named code and the exit code the CLI must use. The CLI is
 * the single place that turns one of these into an exit status, so every
 * refusal reads the same way regardless of which module raised it.
 */

/** Exit statuses. */
export const ExitCode = {
  /** Success — including a run truncated by `--max-calls`. */
  Success: 0,
  /** Partial failure — some folded outcome is `refused`, `rate-limited` or `error`. */
  PartialFailure: 1,
  /** Usage error — unknown flag, missing argument. */
  Usage: 2,
  /** Refused to start — a precondition failed; always prints a named code. */
  Refused: 3,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

/**
 * The set of named codes exit 3 prints — the whole table, in order. Listed here so
 * every module draws from one vocabulary.
 *
 * The table is **closed** at these thirteen: a refusal without a row is a
 * gap to report rather than a code to invent.
 *
 * `E_NO_REPO` is the thirteenth, added on 2026-08-16 for the refusal outside a
 * git repository, which until then was a plain error mapped to exit 1.
 *
 * Note that a **mid-run I/O fault is not one of these**: exit 3 means
 * refused to start, while a short write, a failed rename or a full disk during
 * a cell is that cell's `error` outcome and reaches the exit status
 * through the ordinary fold, which is exit 1.
 */
export type NamedErrorCode =
  | 'E_NO_STUDY'
  | 'E_NO_CREDENTIAL'
  | 'E_NO_LFS'
  | 'E_ENDPOINT_UNKNOWN'
  | 'E_PARAM_COLLISION'
  | 'E_CAP_OVERRIDE_INVALID'
  | 'E_KEY_COLLISION'
  | 'E_CAP_UNKNOWN'
  | 'E_CAP_EXCEEDED'
  | 'E_CONFIG_INVALID'
  | 'E_INPUT_INVALID'
  | 'E_NOT_CANONICAL'
  | 'E_NO_REPO';

/** An error carrying a named code and the exit status for it. */
export class MediaLabError extends Error {
  readonly code: NamedErrorCode;
  readonly exitCode: ExitCodeValue;

  constructor(code: NamedErrorCode, message: string, exitCode: ExitCodeValue = ExitCode.Refused) {
    super(message);
    this.name = 'MediaLabError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** Narrows an unknown caught value to a `MediaLabError`. */
export function isMediaLabError(value: unknown): value is MediaLabError {
  return value instanceof MediaLabError;
}
