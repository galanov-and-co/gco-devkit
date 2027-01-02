import type { Effort } from './contracts.js';

/** Every error the package reports carries one of these kinds. */
export const ERROR_KINDS = [
  'limit',
  'transient',
  'auth',
  'refusal',
  'invalid',
  'invalid_output',
  'aborted',
  'max_steps',
  'unknown',
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];

/**
 * What an error's kind leaves open, where the vendor's reply says it. `account_needs_top_up`: the key is good, and the
 * vendor refuses every request until the account is topped up. Its kind is `auth`, as a bad key's is.
 */
export type ErrorReason = 'account_needs_top_up';

/** An error as events and the stream carry it: plain data, never a key or a spec. */
export interface ErrorInfo {
  kind: ErrorKind;
  message: string;
  /** Set only where the vendor's reply says it. */
  reason?: ErrorReason;
  /** A subscription limit's reset time, ISO 8601, when the vendor gives one. */
  resetsAt?: string;
  /** The retries made, on the last failure of a retried turn or attempt. */
  retries?: number;
  /** A vendor's `Retry-After`, in milliseconds, when the adapter has one. */
  retryAfterMs?: number;
  /**
   * Where the package knows no request left: a media submit's failure with no submit request sent, or a turn's
   * with no model request sent, which has no cost and is left out of the run's total.
   */
  sent?: false;
}

/** One failed attempt of a run, as the final `error` lists it. */
export interface AttemptError {
  harness: string;
  model: string;
  effort?: Effort;
  error: ErrorInfo;
}

/** A harness the breaker skipped, with the time it is skipped until. */
export interface SkippedHarness {
  harness: string;
  until: string;
}

interface AgentErrorDetails {
  reason?: ErrorReason;
  resetsAt?: string;
  retries?: number;
  retryAfterMs?: number;
  attempts?: readonly AttemptError[];
  skipped?: readonly SkippedHarness[];
  /** No media submit request left, or no model request of the turn. */
  sent?: false;
  /** What a refusal rests on, when it is another error. */
  cause?: unknown;
}

/** The package's one error class. Adapters report their vendor's failures as one of these. */
export class AgentError extends Error {
  readonly kind: ErrorKind;
  readonly reason?: ErrorReason;
  readonly resetsAt?: string;
  readonly retries?: number;
  readonly retryAfterMs?: number;
  /** No media submit request left, or no model request of the turn: set only where the package knows it. */
  readonly sent?: false;
  readonly attempts: readonly AttemptError[];
  readonly skipped: readonly SkippedHarness[];

  constructor(kind: ErrorKind, message: string, details: AgentErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'AgentError';
    this.kind = kind;
    if (details.reason !== undefined) this.reason = details.reason;
    if (details.resetsAt !== undefined) this.resetsAt = details.resetsAt;
    if (details.retries !== undefined) this.retries = details.retries;
    if (details.retryAfterMs !== undefined) this.retryAfterMs = details.retryAfterMs;
    if (details.sent === false) this.sent = false;
    this.attempts = details.attempts ?? [];
    this.skipped = details.skipped ?? [];
  }

  /** The error as plain data for an event. */
  info(): ErrorInfo {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      ...(this.resetsAt === undefined ? {} : { resetsAt: this.resetsAt }),
      ...(this.retries === undefined ? {} : { retries: this.retries }),
      ...(this.retryAfterMs === undefined ? {} : { retryAfterMs: this.retryAfterMs }),
      ...(this.sent === false ? { sent: false as const } : {}),
    };
  }

  /** The same error with the retries made. */
  withRetries(retries: number): AgentError {
    return new AgentError(this.kind, this.message, {
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      ...(this.resetsAt === undefined ? {} : { resetsAt: this.resetsAt }),
      ...(this.retryAfterMs === undefined ? {} : { retryAfterMs: this.retryAfterMs }),
      ...(this.sent === false ? { sent: false as const } : {}),
      retries,
      attempts: this.attempts,
      skipped: this.skipped,
    });
  }
}

const VENDOR = 'failed on a vendor error (a server error, overload or lost connection)';

/** An error's fixed body: built from the kind and its structured fields alone, never the vendor's message. */
function body(error: ErrorInfo, transient: (vendor: string) => string): string {
  switch (error.kind) {
    case 'limit':
      return error.resetsAt === undefined
        ? "hit its harness's usage limit and the vendor gave no reset time"
        : `hit its harness's usage limit, which resets at ${error.resetsAt}`;
    case 'transient':
      return transient(VENDOR);
    case 'auth':
      if (error.reason === 'account_needs_top_up') return 'needs its vendor account topped up';
      return "lost its harness's login";
    case 'refusal':
      return 'was refused by the model or provider (content policy)';
    case 'invalid':
      return 'sent a request its harness rejected as invalid';
    default:
      return 'failed on an error the package does not recognise';
  }
}

/**
 * A session's error as a model reads it: the `error` of `session_list` and `session_read`, the tool error of a
 * `session_message` to it, and its report to its creator.
 */
export function errorSentence(sessionId: string, error: ErrorInfo): string {
  const text = body(error, (vendor) =>
    error.retries === undefined
      ? `${vendor} when its transcript was resumed`
      : `${vendor} after ${error.retries} retries`,
  );
  return `Session ${sessionId} ${text}; create a new session.`;
}

/** One option a fresh session tried or skipped, in resolution order. */
export interface NoSessionOption {
  readonly harness: string;
  readonly model: string;
  /** A skip is a `limit` with the skip's `until` as its `resetsAt`. */
  readonly error: ErrorInfo;
}

/** A `session_create` item left with no cell, as its `{ error }` entry. */
export function noSessionSentence(options: readonly NoSessionOption[]): string {
  const parts = options.map(
    (option) =>
      `${option.harness} ${option.model} ${body(option.error, (vendor) =>
        option.error.retries === undefined
          ? vendor
          : `${vendor} after ${option.error.retries} retries`,
      )}`,
  );
  return `No session was created; ${parts.join('; ')}; create a new session.`;
}

/**
 * A media job's submit that got no reply to read: the request failed at the connection, its reply's body could not
 * be read, or no reply came in the time a request is given. Whether the provider took the job is not known, so the
 * job is submitted nowhere else.
 */
export class SubmitUnanswered extends AgentError {
  constructor(message: string, cause: unknown) {
    super('transient', message, { cause });
  }
}

/**
 * A media job's poll that did not answer for the job: the provider's reply stated a failure of the read (a 401, 403
 * or 429, or a reply that is not the provider's), or no reply came. `replied` says whether a reply came, which the
 * age rule reads: a read with no reply leaves any job in progress.
 */
export class PollFailure extends AgentError {
  readonly replied: boolean;

  constructor(
    kind: ErrorKind,
    message: string,
    details: {
      readonly replied: boolean;
      readonly reason?: ErrorReason;
      readonly retryAfterMs?: number;
      readonly cause?: unknown;
    },
  ) {
    super(kind, message, {
      ...(details.reason === undefined ? {} : { reason: details.reason }),
      ...(details.retryAfterMs === undefined ? {} : { retryAfterMs: details.retryAfterMs }),
      ...(details.cause === undefined ? {} : { cause: details.cause }),
    });
    this.name = 'PollFailure';
    this.replied = details.replied;
  }
}
