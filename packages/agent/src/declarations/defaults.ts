// The package's fixed numbers, each in one place (D28). Later phases add theirs.
export const defaults = {
  /** A run's step cap when `createAgent` sets none (D27). */
  maxSteps: 200,
  /** How long the stopping routine waits for interrupted turns before it kills them: `stop()`'s default (RFC §14). */
  stopTimeoutMs: 30_000,
  /** Characters per token when `maxResultTokens` becomes a character cap (D13). */
  charsPerToken: 4,
  /**
   * How long a model request in `run()` may wait for its response's status before it is ended as `transient`
   * (D17 R3 (3)). Twice, rounded up, the longest wait measured: 148,449 ms for a vision call on a 5.4 MB picture,
   * its upload included (vision-path-measurements.md §5 (a)).
   */
  firstByteMs: 300_000,
  /**
   * Pixels per token when a picture given as bytes is counted for a failed attempt's estimate (decision 22). At 750
   * the one picture measured, 1344 × 2240, counts 4,015 tokens, above the 3,868 input tokens its request took with
   * a 1,298-character question at the model's default detail, and the 3,335 it took at `high`.
   */
  picturePixelsPerToken: 750,
  /** The cap on one tool result in characters, whatever `maxResultTokens` asks for (D13). */
  maxResultChars: 500_000,
  /** The longest a media job's id may be, in characters. */
  mediaJobIdChars: 512,
  /** How long a job's `wait()`, `job_wait` and a done run's wait for its jobs last when no shorter one is asked. */
  mediaWaitMs: 900_000,
  /** The first wait between two polls of a job, doubled after each to `mediaPollMaxMs`. */
  mediaPollMs: 1000,
  /** The longest wait between two polls of a job. */
  mediaPollMaxMs: 10_000,
  /**
   * How long any one request of a media adapter is waited on before it counts as a request without a reply, and
   * how long a download may go without a byte.
   */
  mediaFailMs: 60_000,
  /** A job older than this, in seconds, whose read is answered but not finally, closes `failed`. */
  mediaJobMaxAgeS: 86_400,
  /** How long one reference's upload may take in all. */
  mediaUploadMs: 300_000,
  /** The lifetime an uploaded reference is given, in seconds. */
  mediaUploadLifetimeS: 86_400,
  /**
   * An upload is reused only while it has this much of its lifetime left, in seconds, and the link signed for a
   * submit lasts as long.
   */
  mediaUploadReuseS: 3600,
  /**
   * The largest reference image a session's image tool reads, 16 MiB: five times the largest reference measured
   * (a 3,106,468-byte PNG), no vendor limit being known.
   */
  mediaReferenceBytes: 16 * 1024 * 1024,
  /**
   * How long a request its caller ended before the reply is held for that reply before it is reset
   * (src/held-fetch.ts). A reply that comes in time has its body cancelled.
   */
  abortHoldMs: 10_000,
} as const;

/** The retries a `transient` failure gets (D29 S5). */
export const RETRIES = 3;
/** The delay before each retry, each scaled by a random factor in [1 - RETRY_JITTER, 1 + RETRY_JITTER] (D29 S5). */
export const RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 60_000];
export const RETRY_JITTER = 0.2;
/** A vendor's `Retry-After` is honoured up to this (D29 S5). */
export const RETRY_AFTER_MAX_MS = 120_000;
/** The wait before a retry or a poll: the scheduled one, or a vendor's `Retry-After` when longer, up to its cap. */
export const retryWait = (scheduledMs: number, retryAfterMs: number | undefined): number =>
  Math.max(scheduledMs, Math.min(retryAfterMs ?? 0, RETRY_AFTER_MAX_MS));
/** The input of a retry's `start`, ahead of any message queued meanwhile (D29 S5). */
export const RETRY_NOTE = 'Your previous turn was cut off by a vendor error. Continue it.';
/** How long the breaker skips a subscription whose `limit` gave no reset time (D29 S9). */
export const LIMIT_COOLDOWN_MS = 3_600_000;
