// The log's event table as types, and the stream a run yields.
import type { AuthMethod, Cost, Effort, ToolingLevel, Usage } from './contracts.js';
import type { AttemptError, ErrorInfo, ErrorKind, ErrorReason, SkippedHarness } from './errors.js';
import type { JobMeta } from './jobs.js';

/** The model a session was created on: a category, or the top session's exact model. */
export type ModelChoice = string | ExactModel;

export interface ExactModel {
  readonly harness: string;
  readonly id: string;
  readonly effort?: Effort;
}

/** A retry's number and delay. */
export interface Retry {
  readonly n: number;
  readonly delayMs: number;
}

export type RunOutcome = 'done' | 'error' | 'stopped' | 'killed';
export type TurnOutcome = 'done' | 'error' | 'aborted' | 'unknown';

/** The fields of each event type, without the four every event carries. */
export interface EventFields {
  'run.started': {
    continued: boolean;
    /** Always `agent`: `media` is read only from a log 0.3.0 wrote for a media run, which is refused. */
    kind: 'agent' | 'media';
    harnesses: readonly { harness: string; access: AuthMethod; provider?: string }[];
    tools: readonly string[];
    tooling: ToolingLevel;
    maxSteps?: number;
  };
  'run.recovered': {
    droppedLines: number;
    reason?: 'unparseable' | 'sequence' | 'unknown-reference';
    /** Each turn started and never finished, which continuing a run reports and closes by id. */
    unfinishedTurns: readonly { sessionId: string; turnId: string }[];
  };
  'run.stopped': { outcome: RunOutcome; error?: ErrorInfo };
  'model.attempted': {
    /** On `ok`, logged after `session.created`, and on a resumed session's attempts. */
    sessionId?: string;
    /** A fresh child's attempt before its acknowledgement: its creator's `session_create` call and its index. */
    callId?: string;
    item?: number;
    category?: string;
    harness: string;
    model: string;
    effort?: Effort;
    outcome: 'ok' | 'error';
    error?: ErrorInfo;
    /** A failure that will be retried. */
    retry?: Retry;
  };
  'harness.skipped': {
    harness: string;
    access: AuthMethod;
    until: string;
    /** A resumed session whose harness the breaker skipped, which makes it `error`. */
    sessionId?: string;
    /** A fresh child's skip, against its creator's `session_create` call and its index. */
    callId?: string;
    item?: number;
  };
  /** Logged at the acknowledgement: the session exists from here, with its harness's id. */
  'session.created': {
    sessionId: string;
    parentSessionId?: string;
    /** When a category was asked for. */
    category?: string;
    harness: string;
    /** The exact model it runs on. */
    model: string;
    effort?: Effort;
    tooling: ToolingLevel;
    prompt?: string;
  };
  /** A fresh attempt's `close()` that rejected carries its creator's call in place of a session id. */
  'session.closeFailed': { sessionId?: string; callId?: string; item?: number; error: string };
  'turn.started': { sessionId: string; turnId: string; vendor?: true };
  'turn.finished': {
    sessionId: string;
    turnId: string;
    outcome: TurnOutcome;
    usage: Usage;
    cost: Cost;
    error?: ErrorInfo;
    coverage?: 'count';
    /** A `transient` failure that will be retried: the session stays active and not `error`. */
    retry?: Retry;
  };
  'message.sent': { messageId: string; from: string; to: string; text: string };
  'message.delivered': { messageId: string };
  'task.created': {
    taskId: string;
    parentTaskId?: string;
    title: string;
    status: string;
    by: string;
  };
  'task.updated': { taskId: string; status?: string; holder?: string; note: string; by: string };
  'task.logged': { taskId: string; note: string; by: string };
  'tool.calling': { sessionId: string; callId: string; tool: string };
  'tool.called': { callId: string; ok: boolean; ms: number };
  /** A job a tool submitted, logged before its id is answered. */
  'job.submitted': {
    jobId: string;
    meta: JobMeta;
    sessionId?: string;
  };
  /** A job's final answer, logged once its files are kept in the run folder or known gone. */
  'job.finished': {
    jobId: string;
    status: 'finished' | 'failed';
    /** A finished job's files, as paths in the run folder. */
    files?: readonly string[];
    cost: Cost;
    error?: ErrorInfo;
    /** A finished job whose files the provider no longer holds: kind `invalid`, never tried again. */
    filesError?: ErrorInfo;
  };
}

export type EventType = keyof EventFields;

interface EventBase<T extends EventType> {
  seq: number;
  /** ISO 8601. */
  at: string;
  runId: string;
  type: T;
}

/** One logged event of type `T`. */
export type EventOf<T extends EventType> = EventBase<T> & EventFields[T];

/** Any logged event. */
export type LogEvent = { [T in EventType]: EventOf<T> }[EventType];

/** An event as the core hands it to the log, before `seq`, `at` and `runId` are added. */
export type EventDraft = { [T in EventType]: { type: T } & EventFields[T] }[EventType];

/** A text delta: streamed, never logged. */
export interface TextEvent {
  type: 'text';
  sessionId: string;
  delta: string;
}

/** The run's final event on success. */
export interface DoneEvent {
  type: 'done';
  text: string;
  output?: unknown;
  usage: Usage;
  cost: Cost;
  /** The jobs still open after the done run's wait, by id: collect them with `get(id)` or a continue. */
  openJobs?: readonly string[];
  /** The finished jobs whose files were not kept in the run folder by the end of the wait, by id. */
  pendingFiles?: readonly string[];
}

/** The run's final event on failure. */
export interface ErrorEvent {
  type: 'error';
  kind: ErrorKind;
  message: string;
  /** As `ErrorInfo.reason`. */
  reason?: ErrorReason;
  attempts: readonly AttemptError[];
  /**
   * When the breaker skipped a cell of the top session, on the top session's own error, or of any session of the
   * run, on any other end: each of those skipped harnesses once, with its latest reset time.
   */
  resets?: readonly SkippedHarness[];
}

/** What a run's stream yields: every log event as it is written, text deltas, then `done` or `error`. */
export type RunStreamEvent = LogEvent | TextEvent | DoneEvent | ErrorEvent;
