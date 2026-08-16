/**
 * The named-exit mechanism (contract.md §1).
 *
 * Library modules never call `process.exit`: they throw a `MediaLabError`
 * carrying the named code and the exit code the CLI must use. Phase 3's CLI is
 * the single place that turns one of these into an exit status, so every
 * refusal reads the same way regardless of which module raised it.
 */

/** Exit statuses, fixed by contract §1. */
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
 * The set of named codes exit 3 prints — contract §1's table, in its order and
 * in full. Listed here so every phase draws from one vocabulary; the conditions
 * and the commands each is checked on are in the contract, not restated in
 * code.
 *
 * §1's table is **closed** at these thirteen: a refusal without a row is a
 * contract gap to report rather than a code to invent, so nothing is added here
 * without an amendment to §1 first.
 *
 * `E_NO_REPO` is the thirteenth, added to §1 on 2026-08-16 — and it is the
 * closed table working rather than failing. §11 mandated a refusal outside a git
 * repository, Phase 5 found no row for it, **reported the gap rather than
 * inventing a code**, and shipped the refusal as a plain error mapped to exit 1
 * in the meantime. The row exists now, so the interim is gone.
 *
 * Note that a **mid-run I/O fault is not one of these** (§1): exit 3 means
 * refused to start, while a short write, a failed rename or a full disk during
 * a cell is that cell's `error` outcome (§9) and reaches the exit status
 * through §1's ordinary fold, which is exit 1.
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

/** An error carrying the contract's named code and the exit status for it. */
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

