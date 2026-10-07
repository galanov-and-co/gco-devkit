// The package's fixed numbers, each in one place (D28). Later phases add theirs.
export const defaults = {
  /** A run's step cap when `createAgent` sets none (D27). */
  maxSteps: 200,
  /** How long the stopping routine waits for interrupted turns before it kills them: `stop()`'s default (RFC §14). */
  stopTimeoutMs: 30_000,
  /** Characters per token when `maxResultTokens` becomes a character cap (D13). */
  charsPerToken: 4,
  /** The cap on one tool result in characters, whatever `maxResultTokens` asks for (D13). */
  maxResultChars: 500_000,
  /** The wait between two reads of a media job's status or result (D23). */
  mediaPollMs: 1000,
  /**
   * How long a media job's reads may go without a reply before the job ends `transient` (D23), and how long any
   * one request of a media provider is waited on before it counts as a request without a reply.
   */
  mediaFailMs: 60_000,
  /**
   * The largest reference image a session's image tool reads, 16 MiB: five times the largest reference measured
   * (a 3,106,468-byte PNG), no vendor limit being known.
   */
  mediaReferenceBytes: 16 * 1024 * 1024,
} as const;

/** The retries a `transient` failure gets (D29 S5). */
export const RETRIES = 3;
/** The delay before each retry, each scaled by a random factor in [1 - RETRY_JITTER, 1 + RETRY_JITTER] (D29 S5). */
export const RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 60_000];
export const RETRY_JITTER = 0.2;
/** A vendor's `Retry-After` is honoured up to this (D29 S5). */
export const RETRY_AFTER_MAX_MS = 120_000;
/** The input of a retry's `start`, ahead of any message queued meanwhile (D29 S5). */
export const RETRY_NOTE = 'Your previous turn was cut off by a vendor error. Continue it.';
/** How long the breaker skips a subscription whose `limit` gave no reset time (D29 S9). */
export const LIMIT_COOLDOWN_MS = 3_600_000;
