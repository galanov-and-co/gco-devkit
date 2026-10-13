// The event log (RFC §12, D7): each event appended synchronously before the package acts on it, state changed only
// through `apply`, recovery to the longest valid prefix, and the sinks. No Node built-in: the file sink and the line
// stream replay reads are in log.server.ts, which only the server entry reaches (D21, D29).

import type { Cost, Effort, ToolingLevel, Usage } from './contracts.js';
import type { ErrorInfo } from './errors.js';
import type {
  EventDraft,
  EventFields,
  EventType,
  LogEvent,
  RunOutcome,
  TurnOutcome,
} from './events.js';
import type { JobMeta } from './jobs.js';

/** One run's log file: its path, and the synchronous append of one line, which throws when it cannot write. */
export interface LogFile {
  readonly file: string;
  append(line: string): void;
}

/** Where a run's events go: a directory of JSONL logs (server, `eventLogDir`), or a callback (both builds). */
export type EventSink =
  | {
      readonly kind: 'dir';
      readonly dir: string;
      /** Whether `<dir>/<runId>/events.jsonl` exists: the run has a log to continue. */
      readonly hasLog: (runId: string) => boolean;
      /** The run's log replayed, and the repair a continue makes before its first append (RFC §13, D29). */
      readonly replay: (runId: string) => LogReplay;
      /** The run's log file, its directory made at the first append. */
      readonly open: (runId: string) => LogFile;
    }
  | { readonly kind: 'callback'; readonly fn: (event: LogEvent) => void };

/** Hands every logged event to `fn`. Text deltas and the final event are not logged, so `fn` never sees them. */
export function onEvent(fn: (event: LogEvent) => void): EventSink {
  return { kind: 'callback', fn };
}

export const LOG_FILE = 'events.jsonl';

export interface TurnState {
  sessionId: string;
  finished: boolean;
  outcome?: TurnOutcome;
  usage?: Usage;
  cost?: Cost;
  /** The turn's error said no model request left: with no cost, the turn is no part of the run's total. */
  sent?: false;
  vendor: boolean;
}

/** A session as its `session.created` recorded it: the cell a resumed session runs on alone (D4, D29 S1). */
export interface SessionState {
  parentSessionId?: string;
  /** The category it was created on, when one was asked for. */
  category?: string;
  harness: string;
  model: string;
  effort?: Effort;
  tooling: ToolingLevel;
  prompt?: string;
}

export interface MessageState {
  from: string;
  to: string;
  text: string;
  delivered: boolean;
}

export interface TaskNote {
  note: string;
  by: string;
  status?: string;
}

export interface TaskState {
  title: string;
  parentTaskId?: string;
  status: string;
  /** The session that last set it `in_progress` (D4). */
  holder?: string;
  createdBy: string;
  notes: TaskNote[];
}

/** A job as its `job.submitted` recorded it, and its `job.finished` once logged: what a continue polls again. */
export interface JobState {
  meta: JobMeta;
  sessionId?: string;
  /** Its `job.finished`: absent while the job is open or its files are not kept. */
  finished?: {
    status: 'finished' | 'failed';
    files: readonly string[];
    cost: Cost;
    error?: ErrorInfo;
    filesError?: ErrorInfo;
  };
}

/** What the last `run.started` recorded, which a continue is checked against (RFC §13). */
export interface RecordedRun {
  kind: 'agent' | 'media';
  harnesses: readonly string[];
  tools: readonly string[];
  tooling: ToolingLevel;
}

/** A run's state, rebuilt by applying its events in order. */
export interface RunState {
  lastSeq: number;
  recorded?: RecordedRun;
  /** The first session created with no parent. */
  top?: string;
  sessions: Map<string, SessionState>;
  turns: Map<string, TurnState>;
  messages: Map<string, MessageState>;
  tasks: Map<string, TaskState>;
  jobs: Map<string, JobState>;
  calls: Map<string, { sessionId: string; tool: string; called: boolean }>;
  /** Sessions `error` in this run, with the error their sentence is built from (D4, D29 S2, S4). */
  terminal: Map<string, ErrorInfo>;
  /** Sessions whose last failure is retried: active, not `error`, until the retry's outcome (D29 S5). */
  retrying: Set<string>;
  /** Logged `turn.started` and `message.delivered` events: the steps taken (D27). */
  steps: number;
  stopped?: RunOutcome;
}

export function emptyState(): RunState {
  return {
    lastSeq: 0,
    sessions: new Map(),
    turns: new Map(),
    messages: new Map(),
    tasks: new Map(),
    jobs: new Map(),
    calls: new Map(),
    terminal: new Map(),
    retrying: new Set(),
    steps: 0,
  };
}

/** An event that names a task, session, message, call or job no earlier event created. */
export class UnknownReference extends Error {}

function need(present: boolean, what: string): void {
  if (!present) throw new UnknownReference(`unknown ${what}`);
}

/** The only state change: the live run and replay both call it. A refused event changes nothing. */
export function apply(state: RunState, event: LogEvent): void {
  change(state, event);
  state.lastSeq = event.seq;
}

function change(state: RunState, event: LogEvent): void {
  switch (event.type) {
    case 'run.started':
      // A continued run starts with no terminal session and not stopped: terminal lasts one run (D4).
      state.recorded = {
        kind: event.kind,
        harnesses: event.harnesses.map((h) => h.harness),
        tools: [...event.tools],
        tooling: event.tooling,
      };
      state.terminal.clear();
      // A retry pending at a process death is not resumed: only a §13 item wakes the session (D29 S5).
      state.retrying.clear();
      delete state.stopped;
      return;
    case 'run.recovered':
      for (const { turnId } of event.unfinishedTurns) need(state.turns.has(turnId), 'turn');
      // Each turn left open is closed with an unknown outcome and cost, so it is listed once (D29).
      for (const { turnId } of event.unfinishedTurns) {
        Object.assign(state.turns.get(turnId)!, {
          finished: true,
          outcome: 'unknown',
          cost: { source: 'unknown' },
        });
      }
      return;
    case 'harness.skipped':
      if (event.callId !== undefined) need(state.calls.has(event.callId), 'call');
      if (event.sessionId !== undefined) {
        need(state.sessions.has(event.sessionId), 'session');
        // A resumed session's harness skipped is a failed resume (D29 S2, S10).
        state.retrying.delete(event.sessionId);
        state.terminal.set(event.sessionId, {
          kind: 'limit',
          message: `${event.harness} is skipped until ${event.until}`,
          resetsAt: event.until,
        });
      }
      return;
    case 'run.stopped':
      state.stopped = event.outcome;
      return;
    case 'session.created':
      // The cell a continue resumes the session on: a harness the run did not list has no entry (D4, D29 S1).
      need(state.recorded?.harnesses.includes(event.harness) ?? false, 'harness');
      if (event.parentSessionId !== undefined)
        need(state.sessions.has(event.parentSessionId), 'session');
      state.sessions.set(event.sessionId, {
        ...(event.parentSessionId === undefined ? {} : { parentSessionId: event.parentSessionId }),
        ...(event.category === undefined ? {} : { category: event.category }),
        harness: event.harness,
        model: event.model,
        ...(event.effort === undefined ? {} : { effort: event.effort }),
        tooling: event.tooling,
        ...(event.prompt === undefined ? {} : { prompt: event.prompt }),
      });
      if (event.parentSessionId === undefined) state.top ??= event.sessionId;
      return;
    case 'model.attempted': {
      if (event.callId !== undefined) need(state.calls.has(event.callId), 'call');
      const sessionId = event.sessionId;
      if (sessionId === undefined) return;
      need(state.sessions.has(sessionId), 'session');
      if (event.outcome === 'ok' || event.retry === undefined) state.retrying.delete(sessionId);
      if (event.retry !== undefined) state.retrying.add(sessionId);
      // A resumed attempt's failure, not retried and not a stop, is a failed resume (D29 S2).
      else if (event.outcome === 'error' && event.error?.kind !== 'aborted')
        state.terminal.set(sessionId, event.error ?? { kind: 'unknown', message: '' });
      return;
    }
    case 'session.closeFailed':
      if (event.callId !== undefined) need(state.calls.has(event.callId), 'call');
      if (event.sessionId !== undefined) need(state.sessions.has(event.sessionId), 'session');
      return;
    case 'turn.started':
      need(state.sessions.has(event.sessionId), 'session');
      state.turns.set(event.turnId, {
        sessionId: event.sessionId,
        finished: false,
        vendor: event.vendor === true,
      });
      state.steps += 1;
      return;
    case 'turn.finished': {
      const turn = state.turns.get(event.turnId);
      need(turn !== undefined, 'turn');
      Object.assign(turn!, {
        finished: true,
        outcome: event.outcome,
        usage: event.usage,
        cost: event.cost,
        ...(event.error?.sent === false ? { sent: false as const } : {}),
      });
      // A turn ended in error makes its session `error`, unless the failure is retried (D4, D29 S5).
      if (event.outcome === 'error') {
        if (event.retry !== undefined) state.retrying.add(event.sessionId);
        else {
          state.retrying.delete(event.sessionId);
          state.terminal.set(event.sessionId, event.error ?? { kind: 'unknown', message: '' });
        }
      }
      return;
    }
    case 'message.sent':
      need(state.sessions.has(event.from) && state.sessions.has(event.to), 'session');
      state.messages.set(event.messageId, {
        from: event.from,
        to: event.to,
        text: event.text,
        delivered: false,
      });
      return;
    case 'message.delivered': {
      const message = state.messages.get(event.messageId);
      need(message !== undefined, 'message');
      message!.delivered = true;
      state.steps += 1;
      return;
    }
    case 'task.created':
      if (event.parentTaskId !== undefined) need(state.tasks.has(event.parentTaskId), 'task');
      state.tasks.set(event.taskId, {
        title: event.title,
        status: event.status,
        createdBy: event.by,
        notes: [],
        ...(event.parentTaskId === undefined ? {} : { parentTaskId: event.parentTaskId }),
        // Created `in_progress`, its creator is the session that set it so: the holder (D4).
        ...(event.status === 'in_progress' ? { holder: event.by } : {}),
      });
      return;
    case 'task.updated': {
      const task = state.tasks.get(event.taskId);
      need(task !== undefined, 'task');
      if (event.status !== undefined) task!.status = event.status;
      if (event.holder !== undefined) task!.holder = event.holder;
      task!.notes.push({
        note: event.note,
        by: event.by,
        ...(event.status === undefined ? {} : { status: event.status }),
      });
      return;
    }
    case 'task.logged': {
      const task = state.tasks.get(event.taskId);
      need(task !== undefined, 'task');
      task!.notes.push({ note: event.note, by: event.by });
      return;
    }
    case 'tool.calling':
      need(state.sessions.has(event.sessionId), 'session');
      state.calls.set(event.callId, {
        sessionId: event.sessionId,
        tool: event.tool,
        called: false,
      });
      return;
    case 'tool.called': {
      const call = state.calls.get(event.callId);
      need(call !== undefined, 'call');
      call!.called = true;
      return;
    }
    case 'job.submitted':
      if (event.sessionId !== undefined) need(state.sessions.has(event.sessionId), 'session');
      state.jobs.set(event.jobId, {
        meta: event.meta,
        ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
      });
      return;
    case 'job.finished': {
      const job = state.jobs.get(event.jobId);
      need(job !== undefined, 'job');
      job!.finished = {
        status: event.status,
        files: [...(event.files ?? [])],
        cost: event.cost,
        ...(event.error === undefined ? {} : { error: event.error }),
        ...(event.filesError === undefined ? {} : { filesError: event.filesError }),
      };
      return;
    }
  }
}

export interface RunLogOptions {
  readonly runId: string;
  /** The run's file under the agent's `eventLogDir`, if any. */
  readonly file?: LogFile;
  readonly callbacks: readonly ((event: LogEvent) => void)[];
  readonly state?: RunState;
}

/**
 * One run's log: append writes the line, applies the event, then hands it to the sinks. Once a write fails, every
 * event from that one on is applied in memory only, so the state still follows the run, and reaches neither the file
 * nor the callbacks, whose stream ends at the last event written (D29).
 */
export class RunLog {
  readonly runId: string;
  readonly state: RunState;
  readonly file: string | undefined;
  private readonly sink: LogFile | undefined;
  private readonly callbacks: readonly ((event: LogEvent) => void)[];
  /** The error of the first append that could not write the file; later appends only change the state (D29). */
  writeError: unknown = undefined;

  constructor(options: RunLogOptions) {
    this.runId = options.runId;
    this.state = options.state ?? emptyState();
    this.sink = options.file;
    this.file = options.file?.file;
    this.callbacks = options.callbacks;
  }

  append(draft: EventDraft): LogEvent {
    const event = {
      seq: this.state.lastSeq + 1,
      at: new Date().toISOString(),
      runId: this.runId,
      ...draft,
    };
    if (this.writeError !== undefined) {
      apply(this.state, event);
      return event;
    }
    if (this.sink !== undefined) {
      try {
        this.sink.append(`${JSON.stringify(event)}\n`);
      } catch (error) {
        // Applied, so later events find what this one created; handed to no callback. The run decides the rest.
        this.writeError = error;
        apply(this.state, event);
        throw error;
      }
    }
    apply(this.state, event);
    for (const fn of this.callbacks) {
      try {
        fn(event);
      } catch {
        // A host callback's failure is the host's; it never changes the run.
      }
    }
    return event;
  }
}

const EVENT_TYPES = new Set<string>([
  'run.started',
  'run.recovered',
  'run.stopped',
  'model.attempted',
  'harness.skipped',
  'session.created',
  'session.closeFailed',
  'turn.started',
  'turn.finished',
  'message.sent',
  'message.delivered',
  'task.created',
  'task.updated',
  'task.logged',
  'tool.calling',
  'tool.called',
  'job.submitted',
  'job.finished',
] satisfies EventType[]);

function parse(line: string): LogEvent | undefined {
  try {
    const value = JSON.parse(line) as unknown;
    if (typeof value !== 'object' || value === null) return undefined;
    const event = value as Partial<LogEvent>;
    const valid =
      typeof event.seq === 'number' &&
      typeof event.at === 'string' &&
      typeof event.runId === 'string' &&
      typeof event.type === 'string' &&
      EVENT_TYPES.has(event.type);
    return valid ? (value as LogEvent) : undefined;
  } catch {
    return undefined;
  }
}

/** A log read for a continue: its replay, and the repair that moves its dropped lines aside (D29). */
export interface LogReplay {
  readonly replayed: Replayed;
  repair(): void;
}

export interface Replayed {
  readonly state: RunState;
  /** The `run.recovered` fields when lines were dropped or turns left unfinished, else null. */
  readonly recovered: EventFields['run.recovered'] | null;
  /** How many leading lines were kept: the valid prefix a continue truncates the file to (D29). */
  readonly keptLines: number;
}

/**
 * Recovery to the longest valid prefix, fed one line at a time: it stops at the first line that does not parse,
 * breaks the `seq` sequence or names something no earlier event created, and drops it and every later line.
 */
export class Recovery {
  private readonly state = emptyState();
  private kept = 0;
  private dropped = 0;
  private reason: EventFields['run.recovered']['reason'];

  /** The lines kept so far. */
  get keptLines(): number {
    return this.kept;
  }

  feed(line: string): void {
    if (this.reason !== undefined) {
      this.dropped += 1;
      return;
    }
    const event = parse(line);
    if (event === undefined) this.reason = 'unparseable';
    else if (event.seq !== this.state.lastSeq + 1) this.reason = 'sequence';
    else {
      try {
        apply(this.state, event);
      } catch (error) {
        if (!(error instanceof UnknownReference)) throw error;
        this.reason = 'unknown-reference';
      }
    }
    if (this.reason === undefined) this.kept += 1;
    else this.dropped += 1;
  }

  /** The state of the kept prefix. Turns started and never finished get an unknown outcome and cost. */
  finish(): Replayed {
    const { state } = this;
    const unfinishedTurns: { sessionId: string; turnId: string }[] = [];
    for (const [turnId, turn] of state.turns) {
      if (turn.finished) continue;
      unfinishedTurns.push({ sessionId: turn.sessionId, turnId });
      turn.outcome = 'unknown';
      turn.cost = { source: 'unknown' };
    }
    const keptLines = this.kept;
    if (this.dropped === 0 && unfinishedTurns.length === 0)
      return { state, recovered: null, keptLines };
    return {
      state,
      recovered: {
        droppedLines: this.dropped,
        ...(this.reason === undefined ? {} : { reason: this.reason }),
        unfinishedTurns,
      },
      keptLines,
    };
  }
}

/** Recovers a run's state from its log's lines, read one at a time, never as one string (D7); see `Recovery`. */
export async function recover(lines: AsyncIterable<string>): Promise<Replayed> {
  const recovery = new Recovery();
  for await (const line of lines) recovery.feed(line);
  return recovery.finish();
}
