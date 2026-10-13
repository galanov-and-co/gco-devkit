// run(): the stream (D8), runId rules and continuing a run (RFC §10, §13), routing with fallback before the harness's
// acknowledgement (D5, D6, D29 S1), the `transient` retry (D29 S5), a run's sessions, messages and tasks (RFC §11,
// D4), output validated once at quiet (D12), the run folder (D16), cost (D17), the step cap (D27), stopping (RFC §14)
// and close() once per session (D20).
import type { AgentSetup, HarnessEntry, InputPart, RunInput, RunOptions, Run } from './agent.js';
import { skippedUntil, trip } from './breaker.js';
import { continueRefusal, RESTART_NOTE, unknownOutcome, wakePlan } from './continue.js';
import type {
  Cost,
  Harness,
  HarnessEvent,
  HarnessInput,
  HarnessInputPart,
  HarnessSession,
  SessionSpec,
  ToolCall,
  ToolingLevel,
  ToolResult,
  Usage,
} from './contracts.js';
import { defaults, RETRIES, retryWait, RETRY_JITTER, RETRY_NOTE } from './declarations/defaults.js';
import {
  AgentError,
  errorSentence,
  noSessionSentence,
  type AttemptError,
  type SkippedHarness,
} from './errors.js';
import type { EventDraft, Retry, RunStreamEvent } from './events.js';
import { RunLog, type LogReplay } from './log.js';
import { composeInput, Mailbox, messageText } from './messages.js';
import { ORCHESTRATION, refused, type CoreContext, type Orchestration } from './orchestration.js';
import { checkOutput } from './output.js';
import { isImageType } from './picture-type.js';
import { EventQueue } from './queue.js';
import { categoryKind, movesOn, resolve, type Attempt } from './routing.js';
import { RunFolder } from './run-folder.js';
import { inProgress, runIdFor } from './run-ids.js';
import { heldFromLog, RunJobs } from './run-jobs.js';
import {
  cellRefusal,
  newId,
  planChild,
  sessionView,
  SessionRun,
  TOOLING,
  type CreateEntry,
  type Current,
  type PendingRetry,
} from './sessions.js';
import {
  interruptTarget,
  stopRun,
  type RunEnd,
  type Stoppable,
  type StopTarget,
  type StopWait,
} from './stop.js';
import { taskCreate, taskList, taskLog, taskRead, taskUpdate, type TaskHost } from './tasks.js';
import { checkArgs, resultChars, unsupportedKeyword } from './tool-args.js';

const invalid = (message: string): AgentError => new AgentError('invalid', message);

interface Checked {
  readonly runId: string;
  /** The top session's cells when it starts fresh: a new run, or a continue whose top session was never created. */
  readonly attempts: readonly Attempt[];
  readonly tooling: ToolingLevel;
  /** The log a continue replays (RFC §13). */
  readonly replay?: LogReplay;
}

const DETAILS: readonly unknown[] = ['low', 'high'];

/**
 * Each picture part of `input`: bytes with an `image/*` media type that carries no parameter, or an `https:` link,
 * with no `detail` but `low` or `high` (P6). A link is never quoted: it may carry a signature.
 */
function checkInput(input: RunInput): void {
  if (typeof input === 'string') return;
  for (const [at, part] of input.entries()) {
    if (part.type !== 'image') continue;
    const name = `input: image part ${String(at)}`;
    const data: unknown = part.data;
    if (data instanceof URL) {
      if (data.protocol !== 'https:') throw invalid(`${name} is a link that is not https`);
    } else if (!(data instanceof Uint8Array)) {
      throw invalid(`${name} is neither bytes nor a URL`);
    } else if (typeof part.mediaType !== 'string' || part.mediaType === '') {
      throw invalid(`${name} is bytes with no mediaType`);
    } else if (!isImageType(part.mediaType)) {
      throw invalid(`${name} is bytes whose mediaType is not an image type with no parameter`);
    }
    if (part.detail !== undefined && !DETAILS.includes(part.detail))
      throw invalid(`${name} has detail '${String(part.detail)}'; it takes low or high`);
  }
}

/** The checks a run makes before anything is logged; each throws `invalid`. */
function checkRun(setup: AgentSetup, options: RunOptions): Checked {
  checkInput(options.input);
  const tooling = options.tooling ?? 'full';
  if (!TOOLING.includes(tooling))
    throw invalid(`tooling must be one of ${TOOLING.join(', ')}, not '${String(tooling)}'`);
  const runId = runIdFor(options.runId);
  const model: unknown = options.model;
  if (typeof model !== 'string' && (typeof model !== 'object' || model === null)) {
    throw invalid('run() needs a model: a category, or { harness, id, effort }');
  }
  if (typeof model === 'string' && categoryKind(setup.registry.table, model) === 'media') {
    throw invalid(`${model} is a media category; use image()`);
  }
  if (options.output !== undefined) {
    const keyword = unsupportedKeyword(options.output);
    if (keyword) throw invalid(`output: schema keyword ${keyword} is not supported`);
  }
  let replay: LogReplay | undefined;
  if (setup.hasLog(runId) && setup.replayLog !== undefined) {
    replay = setup.replayLog(runId);
    const refusal = continueRefusal(runId, replay.replayed.state, {
      harnesses: [...setup.harnesses.keys()],
      tools: setup.tools.map((tool) => tool.name),
      tooling,
    });
    if (refusal !== undefined) throw invalid(refusal);
    // Each open job is polled again on this agent's key for its provider: one it cannot reach is refused.
    for (const [jobId, job] of replay.replayed.state.jobs) {
      if (job.finished !== undefined) continue;
      try {
        heldFromLog(setup, jobId);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw invalid(`run ${runId} cannot continue its job ${jobId}: ${reason}`);
      }
    }
  }
  // A recorded top session continues on its own cell; the run's model is for one never acknowledged (D4, D29 S1).
  const resumed = replay?.replayed.state.top !== undefined;
  const attempts = resumed
    ? []
    : resolve({
        routes: setup.registry.routes,
        declared: new Set(setup.harnesses.keys()),
        model: options.model,
        random: setup.random,
      });
  for (const attempt of attempts) {
    const refusal = cellRefusal(setup, attempt, {
      tooling,
      ...(options.output === undefined ? {} : { output: options.output }),
    });
    if (refusal !== undefined) throw invalid(refusal);
  }
  return { runId, attempts, tooling, ...(replay === undefined ? {} : { replay }) };
}

/** Starts a run, or continues one that has a log. Configuration errors and refusals throw at once (RFC §13). */
export function startRun(setup: AgentSetup, options: RunOptions): Run {
  const checked = checkRun(setup, options);
  const engine = new RunEngine(setup, options, checked);
  inProgress.add(checked.runId);
  try {
    engine.begin();
  } catch (error) {
    // Nothing started: the id is free again, and the caller gets the real error (an unwritable log, D29).
    inProgress.delete(checked.runId);
    throw error;
  }
  return {
    runId: checked.runId,
    stop: (stopOptions) => engine.stopping(stopOptions?.timeoutMs ?? defaults.stopTimeoutMs),
    kill: () => engine.killing(),
    [Symbol.asyncIterator]: () => engine.stream[Symbol.asyncIterator](),
  };
}

const zeroUsage: Usage = { input: 0, cached: 0, output: 0 };

/** Awaits every promise in `promises`, including those pushed while it waits (D20: every `close()`). */
export async function settleAll(promises: readonly Promise<void>[]): Promise<void> {
  for (let settled = 0; settled < promises.length;) {
    const batch = promises.slice(settled);
    settled += batch.length;
    await Promise.all(batch);
  }
}

/** How an attempt ended, for its session's loop over its cells (D5, D29 S5). */
type AttemptOutcome =
  /** Nothing more for the loop: acknowledged and over, stopped, or the session's fate settled elsewhere. */
  | { readonly type: 'over' }
  /** Failed unacknowledged in a way that moves to the next cell. */
  | { readonly type: 'next'; readonly error: AgentError }
  /** Failed unacknowledged in a way that tries no further cell. */
  | { readonly type: 'giveUp'; readonly error: AgentError }
  /** Retried on the same cell after `delayMs`, once `closed` (the failed harness session's close) has settled. */
  | {
      readonly type: 'retry';
      readonly n: number;
      readonly delayMs: number;
      readonly closed?: Promise<void>;
      /** The session's pending retry as it was marked; a stop may have cancelled it already. */
      readonly pending: PendingRetry;
    };

/** What a session's `start` carries: its input, and the messages in it, delivered at its acknowledgement (D4). */
interface StartInput {
  readonly input: HarnessInput;
  readonly carried: readonly string[];
}

/** A promise that never settles: a `session_create` pending when the run stopped never returns (D29 S12). */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/**
 * One entry per skipped harness, in the order first skipped, each with its latest reset time: a harness is skipped
 * once per cell and per start (D19).
 */
function perHarness(skips: readonly SkippedHarness[]): SkippedHarness[] {
  // A harness's reset time only moves later (`trip`), so its last skip holds the latest.
  const latest = new Map<string, string>();
  for (const { harness, until } of skips) latest.set(harness, until);
  return [...latest].map(([harness, until]) => ({ harness, until }));
}

class RunEngine implements Stoppable, Orchestration {
  readonly stream = new EventQueue<RunStreamEvent>();
  readonly log: RunLog;
  end: RunEnd | null = null;
  readonly finished: Promise<void>;
  private resolveFinished!: () => void;
  private readonly runId: string;
  /** Every session of the run, acknowledged or not: what the stop routine and close() reach (D20, D27). */
  private readonly runs = new Set<SessionRun>();
  /** The acknowledged sessions by their harness's id: what the tools name (D29 S1). */
  private readonly sessions = new Map<string, SessionRun>();
  private top!: SessionRun;
  private readonly mailbox = new Mailbox();
  private readonly harnesses = new Map<string, Harness>();
  private readonly closes: Promise<void>[] = [];
  private readonly closed = new Map<HarnessSession, Promise<void>>();
  private readonly failures: AttemptError[] = [];
  private readonly skips: SkippedHarness[] = [];
  /** The session whose own error a final error is: its attempts and skips are the error's (RFC §10). */
  private readonly errorOf = new Map<AgentError, SessionRun>();
  readonly folder: RunFolder;
  /** The run's jobs: its table, polled in the background. */
  private readonly jobs: RunJobs;
  /** The jobs the run's end left open, and those whose files are pending. */
  private leftOpen: { openJobs: string[]; pendingFiles: string[] } = {
    openJobs: [],
    pendingFiles: [],
  };
  private readonly handlers = new AbortController();
  private idleWaiters: (() => void)[] = [];
  /** Steps of calls made and not yet answered (D27). */
  private pendingSteps = 0;
  private finalProduced = false;
  /** The run's error once its event log could not be written (D29). */
  private logError: AgentError | undefined;
  /** `run.started` is logged: a failed append from here on fails the run instead of throwing from `run()`. */
  private begun = false;
  private readonly tasks: TaskHost;

  constructor(
    private readonly setup: AgentSetup,
    private readonly options: RunOptions,
    private readonly checked: Checked,
  ) {
    this.runId = checked.runId;
    this.log = new RunLog({
      runId: this.runId,
      ...(setup.openLog === undefined ? {} : { file: setup.openLog(this.runId) }),
      callbacks: setup.callbacks,
      ...(checked.replay === undefined ? {} : { state: checked.replay.replayed.state }),
    });
    this.folder = new RunFolder(setup.tmpRoot, this.runId, setup.files);
    this.finished = new Promise((resolve) => {
      this.resolveFinished = resolve;
    });
    this.tasks = { state: this.log.state, emit: (draft) => this.emit(draft), newId };
    this.jobs = new RunJobs({
      setup,
      folder: this.folder,
      state: this.log.state,
      emit: (draft) => this.emit(draft),
      signal: this.handlers.signal,
      running: () => this.running(),
    });
  }

  begin(): void {
    const replay = this.checked.replay;
    // The dropped lines moved aside and the file cut to its kept prefix before the first append (D29).
    replay?.repair();
    this.emit({
      type: 'run.started',
      continued: replay !== undefined,
      kind: 'agent',
      harnesses: [...this.setup.harnesses.values()].map((entry) => ({
        harness: entry.declaration.id,
        access: entry.method,
        ...(entry.access.kind === 'apiKey' ? { provider: entry.access.provider } : {}),
      })),
      tools: this.setup.tools.map((tool) => tool.name),
      tooling: this.checked.tooling,
      ...(this.setup.maxSteps === Infinity ? {} : { maxSteps: this.setup.maxSteps }),
    });
    const recovered = replay?.replayed.recovered;
    if (recovered) this.emit({ type: 'run.recovered', ...recovered });
    // A continue rebuilds the job table from the log and polls its open jobs; it never submits.
    if (replay !== undefined) this.jobs.restore();
    const input = this.prepareInput(this.options.input);
    this.begun = true;
    if (replay === undefined || this.log.state.top === undefined) {
      // A new run, or a continue whose top session was never acknowledged: it starts afresh (D4, D29 S1).
      this.top = this.fresh({
        model: this.options.model,
        tooling: this.checked.tooling,
        attempts: this.checked.attempts,
      });
      void this.runSession(this.top, { input, carried: [] });
      if (replay === undefined) return;
    }
    this.resume(input);
  }

  private fresh(plan: SessionRun['plan'], origin?: SessionRun['origin']): SessionRun {
    const session = new SessionRun(plan, origin);
    this.runs.add(session);
    return session;
  }

  /** A continue (RFC §13): every recorded session rebuilt on its cell, then the §13 items woken. */
  private resume(input: HarnessInput): void {
    const state = this.log.state;
    for (const [sessionId, recorded] of state.sessions) {
      const cell: Attempt = {
        harness: recorded.harness,
        model: recorded.model,
        ...(recorded.effort === undefined ? {} : { effort: recorded.effort }),
        ...(recorded.category === undefined ? {} : { category: recorded.category }),
      };
      const session = this.fresh({
        model:
          recorded.category ??
          (recorded.parentSessionId === undefined
            ? {
                harness: recorded.harness,
                id: recorded.model,
                ...(recorded.effort === undefined ? {} : { effort: recorded.effort }),
              }
            : recorded.model),
        tooling: recorded.tooling,
        ...(recorded.parentSessionId === undefined ? {} : { parentId: recorded.parentSessionId }),
        ...(recorded.prompt === undefined ? {} : { prompt: recorded.prompt }),
        // A resumed session runs on its recorded cell alone and never moves to another (D4).
        attempts: [cell],
        resumeId: sessionId,
      });
      session.sessionId = sessionId;
      session.created = true;
      this.sessions.set(sessionId, session);
    }
    if (state.top !== undefined) this.top = this.sessions.get(state.top)!;
    for (const [callId, call] of state.calls) {
      if (!call.called)
        this.sessions.get(call.sessionId)!.notices.push(unknownOutcome(call.tool, callId));
    }
    for (const [messageId, message] of state.messages) {
      if (!message.delivered) this.mailbox.hold(message.to, messageId);
    }
    for (const item of wakePlan(state)) {
      if (this.end !== null) return;
      const session = this.sessions.get(item.sessionId)!;
      const carried = this.mailbox.takeAll(session.sessionId);
      const items: HarnessInput[] = item.input ? [input] : [];
      items.push(...carried.map((id) => this.messageInput(id)));
      if (item.note) items.push(RESTART_NOTE);
      items.push(...session.notices);
      session.notices = [];
      this.startSession(session, { input: composeInput(items), carried });
    }
  }

  emit(draft: EventDraft): void {
    if (this.finalProduced) return;
    let event;
    try {
      event = this.log.append(draft);
    } catch (error) {
      if (!this.begun || error !== this.log.writeError) throw error;
      this.logFailed(error);
      return;
    }
    // After a failed write the stream, like the file and the callbacks, carries no further log event (D29).
    if (this.log.writeError === undefined) this.stream.push(event);
  }

  /** A text delta, streamed unless the log could not be written: then only the final error follows (D29). */
  private streamText(session: SessionRun, delta: string): void {
    if (this.log.writeError === undefined)
      this.stream.push({ type: 'text', sessionId: session.sessionId, delta });
  }

  /** A disk error is not the vendor's: the run fails `unknown` naming the log and moves to no other cell (D29). */
  private logFailed(failure: unknown): void {
    const cause = failure instanceof Error ? failure.message : String(failure);
    const message = `the event log ${this.log.file ?? ''} could not be written: ${cause}`;
    this.logError = new AgentError('unknown', message);
    void stopRun(this, {
      timeoutMs: defaults.stopTimeoutMs,
      outcome: 'error',
      error: this.logError,
    }).catch(() => undefined);
  }

  private prepareInput(input: RunInput): HarnessInput {
    if (typeof input === 'string') return input;
    return input.map((part: InputPart): HarnessInputPart => {
      if (part.type !== 'file') return part;
      return { type: 'file', name: part.name, path: this.folder.write(part.name, part.data) };
    });
  }

  // ---- steps (D27) ----

  private stepsUsed(): number {
    return this.log.state.steps + this.pendingSteps;
  }

  private fits(steps: number): boolean {
    return this.stepsUsed() + steps <= this.setup.maxSteps;
  }

  private stopAtCap(): Promise<void> {
    const message = `run ${this.runId} stopped at maxSteps (${this.setup.maxSteps}): raise createAgent({ maxSteps }) and continue the run`;
    return stopRun(this, {
      timeoutMs: defaults.stopTimeoutMs,
      outcome: 'error',
      error: new AgentError('max_steps', message),
    });
  }

  // ---- stopping (RFC §14) ----

  /** `run.stop()`: the routine with the caller's timeout, ending `stopped`. */
  stopping(timeoutMs: number): Promise<void> {
    const error = new AgentError('aborted', `run ${this.runId} stopped`);
    return stopRun(this, { timeoutMs, outcome: 'stopped', error }).catch(() => undefined);
  }

  /** The run handle's kill: the routine with no wait, ending `killed`. */
  killing(): Promise<void> {
    const error = new AgentError('aborted', `run ${this.runId} killed`);
    return stopRun(this, { timeoutMs: 0, outcome: 'killed', error }).catch(() => undefined);
  }

  /** A session's error: its own attempts and skips go with it to the final error (RFC §10). */
  private stopWith(session: SessionRun, error: AgentError): void {
    this.errorOf.set(error, session);
    void stopRun(this, { timeoutMs: defaults.stopTimeoutMs, outcome: 'error', error }).catch(
      () => undefined,
    );
  }

  // ---- sessions ----

  private harness(id: string): Harness {
    let harness = this.harnesses.get(id);
    if (harness === undefined) {
      const factory = this.setup.registry.adapters[id];
      if (factory === undefined) throw invalid(`${id} has no adapter`);
      harness = factory({
        runId: this.runId,
        ...(this.setup.logDir === undefined ? {} : { logDir: this.setup.logDir }),
      });
      this.harnesses.set(id, harness);
    }
    return harness;
  }

  private entry(attempt: Attempt): HarnessEntry {
    return this.setup.harnesses.get(attempt.harness)!;
  }

  /** Where an attempt or skip is logged: a created session's id, else a fresh child's creator call (D29 S1, S12). */
  private origin(
    session: SessionRun,
  ): { sessionId: string } | { callId: string; item: number } | object {
    if (session.created) return { sessionId: session.sessionId };
    if (session.origin !== undefined)
      return { callId: session.origin.callId, item: session.origin.item };
    return {};
  }

  /** Starts a session's first attempt; the session is active from this call (D4). */
  private startSession(session: SessionRun, start: StartInput): void {
    session.active = true;
    void this.runSession(session, start);
  }

  /** Whether no cell after `index` can run now: the breaker skips each (D29 S5's "last cell left"). */
  private lastLeft(cells: readonly Attempt[], index: number): boolean {
    return cells
      .slice(index + 1)
      .every((cell) => skippedUntil(cell.harness, this.entry(cell).method) !== undefined);
  }

  private async runSession(session: SessionRun, first: StartInput): Promise<void> {
    session.active = true;
    let start = first;
    let index = 0;
    let lastError: AgentError | undefined;
    for (;;) {
      if (this.end !== null) {
        // The stopped flag, checked before each cell and each retry: nothing new starts (D27).
        this.mailbox.restore(session.sessionId, start.carried);
        this.markIdle(session);
        return;
      }
      const cells = session.plan.attempts;
      const attempt = cells[index];
      if (attempt === undefined) {
        this.noCell(session, start, lastError);
        return;
      }
      const entry = this.entry(attempt);
      const until = skippedUntil(attempt.harness, entry.method);
      if (until !== undefined) {
        this.emit({
          type: 'harness.skipped',
          harness: attempt.harness,
          access: entry.method,
          until,
          ...this.origin(session),
        });
        session.skips.push({ harness: attempt.harness, until });
        this.skips.push({ harness: attempt.harness, until });
        const skipped = new AgentError('limit', `${attempt.harness} is skipped until ${until}`, {
          resetsAt: until,
        });
        // A created session's harness skipped is a failed resume (D29 S2, S10).
        if (session.created) {
          this.resumeFailed(session, skipped, start.carried);
          return;
        }
        session.options.push({
          harness: attempt.harness,
          model: attempt.model,
          error: skipped.info(),
        });
        index += 1;
        continue;
      }
      // A start takes a step for its turn and one per message it carries; one that would pass the cap is not made.
      const steps = 1 + start.carried.length;
      if (!this.fits(steps)) {
        this.mailbox.restore(session.sessionId, start.carried);
        this.markIdle(session);
        await this.stopAtCap();
        return;
      }
      this.pendingSteps += steps;
      const outcome = await this.runAttempt(session, {
        attempt,
        entry,
        start,
        last: this.lastLeft(cells, index),
      });
      if (outcome.type === 'over') return;
      if (outcome.type === 'next') {
        lastError = outcome.error;
        index += 1;
        continue;
      }
      if (outcome.type === 'giveUp') {
        this.noCell(session, start, outcome.error);
        return;
      }
      if (!(await this.awaitRetry(outcome.pending, outcome, session))) return;
      // After the acknowledgement the retry resumes the session with the note and what was queued meanwhile; before
      // it, the same start again (D29 S5, S11).
      if (session.created) {
        const carried = this.mailbox.takeAll(session.sessionId);
        start = {
          input: composeInput([RETRY_NOTE, ...carried.map((id) => this.messageInput(id))]),
          carried,
        };
        index = 0;
      }
    }
  }

  /** The delay before retry `n`: the jittered schedule, or a vendor's `Retry-After` up to its cap (D29 S5). */
  private retryDelay(n: number, error: AgentError): number {
    const schedule = this.setup.retryDelaysMs;
    const base = schedule[Math.min(n, schedule.length) - 1] ?? 0;
    const scheduled = Math.round(base * (1 + RETRY_JITTER * (2 * Math.random() - 1)));
    return retryWait(scheduled, error.retryAfterMs);
  }

  /** `run.stopped` is logged, or being logged: the run logs nothing more for a session (D27). */
  private stoppedLogged = false;

  /**
   * Marks a retry pending, at the point its failure is logged with the retry mark: a stop that lands before the wait
   * begins finds it and cancels it, as one during the wait does. One that landed inside the logging call itself (an
   * event sink that stops the run) cancels it here; after `run.stopped` nothing more is logged for it, and the mark
   * is cleared when the run is continued, as for a log a process death cut there (D29 S5).
   */
  private pendRetry(session: SessionRun, n: number): PendingRetry {
    let wake = (): void => undefined;
    const woken = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const pending: PendingRetry = { n, cancelled: false, woken, wake };
    session.retry = pending;
    if (this.stoppedLogged) {
      pending.cancelled = true;
      session.retry = null;
      this.markIdle(session);
    } else if (session.interrupted || this.end !== null) this.cancelRetry(session);
    return pending;
  }

  /** Waits out a pending retry: the failed session's close, then the delay. False when a stop cancelled it (D29 S5). */
  private async awaitRetry(
    pending: PendingRetry,
    retry: Extract<AttemptOutcome, { type: 'retry' }>,
    session: SessionRun,
  ): Promise<boolean> {
    if (retry.closed !== undefined) await Promise.race([retry.closed, pending.woken]);
    if (!pending.cancelled) {
      const timer = setTimeout(pending.wake, retry.delayMs);
      await pending.woken;
      clearTimeout(timer);
    }
    if (session.retry === pending) session.retry = null;
    return !pending.cancelled;
  }

  /** A stop during a retry's wait: no start is made, the attempt is logged aborted, the session idle (D29 S5). */
  private cancelRetry(session: SessionRun): void {
    const retry = session.retry;
    if (retry === null) return;
    session.retry = null;
    const attempt = session.plan.attempts[0]!;
    this.attempted(session, attempt, {
      outcome: 'error',
      error: new AgentError('aborted', 'the retry was cancelled by a stop'),
    });
    retry.cancelled = true;
    retry.wake();
    this.markIdle(session);
  }

  /**
   * No cell left before the acknowledgement: the top session fails the run (D4); a fresh child is never created, and
   * its `session_create` item answers with every option it tried or skipped (D29 S12).
   */
  private noCell(session: SessionRun, start: StartInput, lastError: AgentError | undefined): void {
    this.mailbox.restore(session.sessionId, start.carried);
    this.markIdle(session);
    if (this.end !== null) return;
    if (session.isTop) {
      const error =
        lastError ??
        new AgentError(
          'limit',
          `every harness for this call is skipped until its limit resets: ${perHarness(
            session.skips,
          )
            .map((s) => `${s.harness} until ${s.until}`)
            .join(', ')}`,
        );
      this.stopWith(session, error);
      return;
    }
    this.runs.delete(session);
    const settle = session.settle;
    session.settle = null;
    settle?.({ error: noSessionSentence(session.options) });
    this.settle();
  }

  /**
   * A created session's `start` that failed before its acknowledgement, or whose harness the breaker skipped: the
   * session is `error` (D29 S2). The senders waiting on it read its sentence; the creator gets its report unless it
   * is one of them; a top session ends the run.
   */
  private resumeFailed(session: SessionRun, error: AgentError, carried: readonly string[]): void {
    this.mailbox.restore(session.sessionId, carried);
    session.retries = 0;
    this.markIdle(session);
    const sentence = errorSentence(
      session.sessionId,
      this.log.state.terminal.get(session.sessionId) ?? error.info(),
    );
    const waiters = session.waiters;
    session.waiters = [];
    for (const waiter of waiters) waiter.done(sentence);
    if (this.end !== null) return;
    if (session.isTop) {
      this.stopWith(session, error);
      return;
    }
    const parent = session.plan.parentId!;
    if (!waiters.some((waiter) => waiter.from === parent))
      this.send(session, { to: parent, text: sentence });
    this.settle();
  }

  private spec(
    session: SessionRun,
    cell: {
      readonly entry: HarnessEntry;
      readonly attempt: Attempt;
      readonly opened: Promise<void>;
    },
  ): SessionSpec {
    const { entry, attempt, opened } = cell;
    const { tooling, resumeId } = session.plan;
    const output = session.isTop ? this.options.output : undefined;
    return {
      model: attempt.model,
      ...(attempt.effort ? { effort: attempt.effort } : {}),
      access: entry.access,
      tooling,
      builtin: tooling === 'none' ? null : this.setup.builtin,
      tools: {
        specs: this.setup.tools.map((tool) => {
          const chars = resultChars(tool.maxResultTokens);
          return {
            name: tool.name,
            description: tool.description,
            input: tool.input,
            ...(chars === undefined ? {} : { maxResultChars: chars }),
          };
        }),
        call: (call) => this.callTool(session, call, opened),
      },
      workspace: tooling === 'full' && this.setup.workspace,
      mcp: tooling === 'full' ? this.setup.mcp : {},
      ...(output ? { output } : {}),
      keepTranscript: this.setup.logDir !== undefined,
      ...(resumeId === undefined ? {} : { resumeId, costSoFar: this.costSoFar(session) }),
    };
  }

  /** A resumed session's baseline: the sum of its turns' estimated costs, the vendor's running total (D17). */
  private costSoFar(session: SessionRun): number {
    let usd = 0;
    for (const turn of this.log.state.turns.values()) {
      if (turn.sessionId === session.sessionId && turn.cost?.usd !== undefined)
        usd += turn.cost.usd;
    }
    return usd;
  }

  /** One attempt on one cell, until its harness session's events end or the attempt is decided (D5, D6). */
  private async runAttempt(
    session: SessionRun,
    cell: {
      readonly attempt: Attempt;
      readonly entry: HarnessEntry;
      readonly start: StartInput;
      readonly last: boolean;
    },
  ): Promise<AttemptOutcome> {
    const { attempt, entry, start, last } = cell;
    // Made before `start`: an adapter may call our tools from inside it, before the core reads any event.
    let open = (): void => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const harnessSession = this.harness(attempt.harness).start(
      this.spec(session, { entry, attempt, opened }),
      start.input,
    );
    const current: Current = {
      session: harnessSession,
      attempt,
      entry,
      carried: start.carried,
      steps: 1 + start.carried.length,
      last,
      acknowledged: false,
      noFallback: false,
      spend: {},
      over: false,
      opened,
      open,
    };
    session.current = current;
    // A stop issued while `start()` ran, from inside the call, found no target for this attempt: it is interrupted
    // as soon as `start()` returns (D27).
    if (this.end !== null) interruptTarget(this.target(session));
    let outcome: AttemptOutcome = { type: 'over' };
    try {
      for await (const event of harnessSession.events) {
        if (current.over) break;
        const result = this.onEvent(session, current, event);
        if (result !== undefined) {
          outcome = result;
          break;
        }
      }
    } catch (error) {
      // An adapter's events end in `error`, never a throw; a throw is its bug, failed like an unmatched error.
      const message = error instanceof Error ? error.message : String(error);
      if (!current.over) {
        outcome = this.failed(
          session,
          current,
          new AgentError('unknown', `${attempt.harness} session failed: ${message}`),
        );
      }
    }
    if (!current.over) outcome = this.onSessionEnded(session, current);
    // An attempt that ended unacknowledged is closed when it ends, a killed one when its events end (D20).
    if (!current.acknowledged) void this.close(session, harnessSession);
    current.open();
    return outcome;
  }

  /** Handles one harness event; returns the attempt's outcome when the attempt is decided. */
  private onEvent(
    session: SessionRun,
    current: Current,
    event: HarnessEvent,
  ): AttemptOutcome | undefined {
    switch (event.type) {
      case 'acknowledged':
        if (current.acknowledged) return undefined;
        return this.acknowledged(session, current, event.sessionId);
      case 'text':
        if (!current.acknowledged) return this.violation(session, current, 'text');
        if (session.turnId !== null) this.streamText(session, event.delta);
        return undefined;
      case 'turnEnd':
        if (!current.acknowledged) return this.violation(session, current, 'a turn end');
        this.turnEnded(session, current, event);
        return undefined;
      case 'error':
        current.spend = event;
        return this.failed(session, current, event.error);
    }
  }

  /** Output before the acknowledgement breaks the harness contract; the vendor has answered, so no next cell. */
  private violation(session: SessionRun, current: Current, what: string): AttemptOutcome {
    current.noFallback = true;
    return this.failed(
      session,
      current,
      new AgentError(
        'unknown',
        `${current.attempt.harness} sent ${what} before acknowledged, which the harness contract requires first (D29 S1)`,
      ),
    );
  }

  private attempted(
    session: SessionRun,
    attempt: Attempt,
    result: { outcome: 'ok' | 'error'; error?: AgentError; retry?: Retry },
  ): void {
    this.emit({
      type: 'model.attempted',
      ...this.origin(session),
      ...(attempt.category ? { category: attempt.category } : {}),
      harness: attempt.harness,
      model: attempt.model,
      ...(attempt.effort ? { effort: attempt.effort } : {}),
      outcome: result.outcome,
      ...(result.error ? { error: result.error.info() } : {}),
      ...(result.retry ? { retry: result.retry } : {}),
    });
  }

  /**
   * The harness acknowledged the start (D29 S1): a fresh session is created with its id, a resumed one must keep its
   * own; then the attempt is ok, its turn starts, its carried messages are delivered and what waited on it goes.
   */
  private acknowledged(
    session: SessionRun,
    current: Current,
    sessionId: string,
  ): AttemptOutcome | undefined {
    const { attempt } = current;
    if (session.created) {
      if (sessionId !== session.sessionId) {
        current.noFallback = true;
        return this.failed(
          session,
          current,
          new AgentError(
            'unknown',
            `${attempt.harness} resumed session ${session.sessionId} as ${sessionId}`,
          ),
        );
      }
    } else {
      session.sessionId = sessionId;
      session.created = true;
      // A fresh session's retries before its acknowledgement are not its turns' (D29 S5).
      session.retries = 0;
      this.sessions.set(sessionId, session);
      this.emit({
        type: 'session.created',
        sessionId,
        ...(session.plan.parentId === undefined ? {} : { parentSessionId: session.plan.parentId }),
        ...(attempt.category === undefined ? {} : { category: attempt.category }),
        harness: attempt.harness,
        model: attempt.model,
        ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
        tooling: session.plan.tooling,
        ...(session.plan.prompt === undefined ? {} : { prompt: session.plan.prompt }),
      });
      session.plan = { ...session.plan, attempts: [attempt], resumeId: sessionId };
    }
    current.acknowledged = true;
    this.attempted(session, attempt, { outcome: 'ok' });
    this.pendingSteps -= current.steps;
    this.startTurn(session, false);
    // A message carried in the start's input is accepted here, beside model.attempted{ok} (D4).
    for (const messageId of current.carried) this.emit({ type: 'message.delivered', messageId });
    current.open();
    const settle = session.settle;
    session.settle = null;
    settle?.({ session_id: sessionId });
    const waiters = session.waiters;
    session.waiters = [];
    for (const waiter of waiters) waiter.done();
    // An attempt acknowledged while the run stops is interrupted like any turn (D27).
    if (this.end !== null) {
      interruptTarget(this.target(session));
      return undefined;
    }
    // Messages that waited for the acknowledgement go now (D4).
    this.deliver(session);
    return undefined;
  }

  private startTurn(session: SessionRun, vendor: boolean): void {
    session.turnId = newId();
    this.emit({
      type: 'turn.started',
      sessionId: session.sessionId,
      turnId: session.turnId,
      ...(vendor ? { vendor: true as const } : {}),
    });
  }

  private finishTurn(
    session: SessionRun,
    fields: { usage: Usage; cost: Cost; error?: AgentError; coverage?: 'count'; retry?: Retry },
  ): void {
    if (session.turnId === null) return;
    // The core assigns `aborted` to a turn it stopped, whatever the harness reports (D6).
    const outcome = session.interrupted ? 'aborted' : fields.error ? 'error' : 'done';
    const error = session.interrupted ? undefined : fields.error;
    const turnId = session.turnId;
    session.turnId = null;
    this.emit({
      type: 'turn.finished',
      sessionId: session.sessionId,
      turnId,
      outcome,
      usage: fields.usage,
      cost: fields.cost,
      ...(error ? { error: error.info() } : {}),
      ...(fields.coverage ? { coverage: fields.coverage } : {}),
      ...(error && fields.retry ? { retry: fields.retry } : {}),
    });
  }

  private turnEnded(
    session: SessionRun,
    current: Current,
    event: Extract<HarnessEvent, { type: 'turnEnd' }>,
  ): void {
    this.finishTurn(session, {
      usage: event.usage,
      cost: event.cost,
      ...(event.coverage ? { coverage: event.coverage } : {}),
    });
    session.lastResult = {
      text: event.text,
      ...(event.output === undefined ? {} : { output: event.output }),
    };
    if (event.continues) {
      // A vendor-started turn: counted at the turn end that reports it (D27).
      this.startTurn(session, true);
      if (this.end !== null) interruptTarget(this.target(session));
      else if (this.stepsUsed() > this.setup.maxSteps) void this.stopAtCap();
      this.report(session, event.text);
      return;
    }
    // A turn that ended is the end of any retry sequence (D29 S5).
    session.retries = 0;
    if (session.interrupted || this.end !== null) {
      current.over = true;
      this.markIdle(session);
      return;
    }
    this.report(session, event.text);
    this.markIdle(session);
    // Its own queue next: what was not accepted mid-turn wakes it now (D4).
    this.deliver(session);
    this.settle();
  }

  private failed(session: SessionRun, current: Current, reported: AgentError): AttemptOutcome {
    current.over = true;
    const error = session.interrupted ? new AgentError('aborted', reported.message) : reported;
    const { attempt, entry } = current;
    // Any subscription limit trips the breaker, before or after the acknowledgement (D19, D29 S9).
    if (error.kind === 'limit') trip(attempt.harness, entry.method, error.resetsAt);
    return current.acknowledged
      ? this.failedAfterAck(session, current, error)
      : this.failedBeforeAck(session, current, error);
  }

  private recordFailure(session: SessionRun, attempt: Attempt, error: AgentError): void {
    const failure: AttemptError = {
      harness: attempt.harness,
      model: attempt.model,
      ...(attempt.effort ? { effort: attempt.effort } : {}),
      error: error.info(),
    };
    session.failures.push(failure);
    this.failures.push(failure);
  }

  /**
   * An attempt that failed before its acknowledgement (D5, D29 S1): its steps given back, its harness session
   * closed, not awaited (D20). A created session's is a failed resume (S2); a fresh one's moves to the next cell,
   * is retried on the last cell left when `transient` (S5), or gives up.
   */
  private failedBeforeAck(
    session: SessionRun,
    current: Current,
    reported: AgentError,
  ): AttemptOutcome {
    this.pendingSteps -= current.steps;
    current.open();
    session.current = null;
    void this.close(session, current.session);
    const { attempt, entry } = current;
    if (session.interrupted || this.end !== null) {
      this.recordFailure(session, attempt, reported);
      this.attempted(session, attempt, { outcome: 'error', error: reported });
      this.mailbox.restore(session.sessionId, current.carried);
      const waiters = session.waiters;
      session.waiters = [];
      for (const waiter of waiters) waiter.done(`run ${this.runId} is stopping`);
      this.markIdle(session);
      return { type: 'over' };
    }
    const retried = session.retries > 0 && reported.kind === 'transient';
    if (session.created) {
      const error = retried ? reported.withRetries(session.retries) : reported;
      this.recordFailure(session, attempt, error);
      this.attempted(session, attempt, { outcome: 'error', error });
      this.resumeFailed(session, error, current.carried);
      return { type: 'over' };
    }
    if (
      reported.kind === 'transient' &&
      !current.noFallback &&
      current.last &&
      session.retries < RETRIES
    ) {
      const n = session.retries + 1;
      const retry = { n, delayMs: this.retryDelay(n, reported) };
      session.retries = n;
      this.recordFailure(session, attempt, reported);
      this.attempted(session, attempt, { outcome: 'error', error: reported, retry });
      return { type: 'retry', ...retry, pending: this.pendRetry(session, n) };
    }
    const error = retried ? reported.withRetries(session.retries) : reported;
    this.recordFailure(session, attempt, error);
    this.attempted(session, attempt, { outcome: 'error', error });
    session.options.push({ harness: attempt.harness, model: attempt.model, error: error.info() });
    if (!current.noFallback && movesOn(error.kind, entry.method)) return { type: 'next', error };
    return { type: 'giveUp', error };
  }

  /**
   * An acknowledged session's failure: a `transient` one on a turn, with a retry left and no stop, is retried after
   * its harness session closed (D29 S5); any other ends the turn in error, the session `error` for the run: the top
   * session's stops the run, a child's sentence reaches its creator (D4, S4). One with no turn open is the vendor
   * going away while idle: the session is resumed by its next message (S2).
   */
  private failedAfterAck(
    session: SessionRun,
    current: Current,
    reported: AgentError,
  ): AttemptOutcome {
    // What the harness reported for the cut-off turn; zero and unknown when it reported none (D17). An unknown
    // cost beside an error that says no request left is left out of the run's total (`totals`).
    const usage = current.spend.usage ?? zeroUsage;
    const cost = current.spend.cost ?? { source: 'unknown' };
    this.recordFailure(session, current.attempt, reported);
    const hadTurn = session.turnId !== null;
    const stopping = session.interrupted || this.end !== null;
    if (!stopping && !hadTurn) {
      this.endedIdle(session, current);
      return { type: 'over' };
    }
    if (!stopping && reported.kind === 'transient' && session.retries < RETRIES) {
      const n = session.retries + 1;
      const retry = { n, delayMs: this.retryDelay(n, reported) };
      session.retries = n;
      this.finishTurn(session, { usage, cost, error: reported, retry });
      const closed = this.close(session, current.session);
      session.current = null;
      return { type: 'retry', ...retry, closed, pending: this.pendRetry(session, n) };
    }
    const error =
      reported.kind === 'transient' && session.retries > 0
        ? reported.withRetries(session.retries)
        : reported;
    session.retries = 0;
    this.finishTurn(session, { usage, cost, error });
    this.markIdle(session);
    if (stopping) return { type: 'over' };
    if (session.isTop) this.stopWith(session, error);
    else {
      this.send(session, {
        to: session.plan.parentId!,
        text: errorSentence(session.sessionId, error.info()),
      });
      this.settle();
    }
    return { type: 'over' };
  }

  /** The session's events ended with no error: after a kill, or a harness that went away. */
  private onSessionEnded(session: SessionRun, current: Current): AttemptOutcome {
    if (current.acknowledged && session.turnId === null) {
      current.over = true;
      if (this.end === null) this.endedIdle(session, current);
      return { type: 'over' };
    }
    return this.failed(
      session,
      current,
      new AgentError('unknown', 'the session ended without a result'),
    );
  }

  /**
   * Events that ended while the session was idle, its turn over (D29 S2): closed, then resumed on its own cell with
   * `resumeId` its id by its next message or report. Nothing is left to deliver or settle here: its last turn end
   * delivered its queue (a message waiting would have woken it) and settled, a message sent since wakes it at once,
   * and a `message()` still unanswered settles the run when its answer lands, accepted or not (`answered`).
   */
  private endedIdle(session: SessionRun, current: Current): void {
    current.over = true;
    void this.close(session, current.session);
    session.current = null;
  }

  // ---- messages (D4) ----

  private messageInput(messageId: string): string {
    const message = this.log.state.messages.get(messageId)!;
    return messageText(message.from, message.text);
  }

  /** Logs a message and delivers it as soon as its target can take it. */
  private send(from: SessionRun, message: { to: string; text: string }): string {
    const messageId = newId();
    this.emit({
      type: 'message.sent',
      messageId,
      from: from.sessionId,
      to: message.to,
      text: message.text,
    });
    this.mailbox.hold(message.to, messageId);
    this.deliver(this.sessions.get(message.to)!);
    return messageId;
  }

  /** A child's finished turn reaches its creator; an aborted one, or any during a stop, reaches no one (D4). */
  private report(session: SessionRun, text: string): void {
    if (session.isTop || session.interrupted || this.end !== null) return;
    this.send(session, { to: session.plan.parentId!, text });
  }

  /**
   * Delivers what waits for `target`: mid-turn when its harness takes mid-turn input and its turn is active, else
   * as a wake once it is idle; a session with no live harness session is resumed (RFC §13, D29 S2). A terminal
   * session, one waiting on a retry (whose `start` carries its queue, S11) and a stopping run take nothing (D4, D27).
   */
  private deliver(target: SessionRun): void {
    if (this.end !== null || this.log.state.terminal.has(target.sessionId) || !target.created)
      return;
    if (this.mailbox.waitingFor(target.sessionId) === 0 || target.retry !== null) return;
    const current = target.current;
    if (target.idle) {
      this.wake(target);
      return;
    }
    if (!target.active && current === null) {
      this.resumeOnMessage(target);
      return;
    }
    if (
      current !== null &&
      current.acknowledged &&
      !current.over &&
      target.turnId !== null &&
      !target.interrupted &&
      current.entry.declaration.midTurnInput
    ) {
      for (const messageId of this.mailbox.takeMidTurn(target.sessionId)) {
        if (!this.midTurn(target, messageId)) return;
      }
    }
  }

  /** A mid-turn `message()`: one step, counted at the call and given back if not accepted (D27). */
  private midTurn(target: SessionRun, messageId: string): boolean {
    if (!this.fits(1)) {
      this.mailbox.restore(target.sessionId, [messageId]);
      void this.stopAtCap();
      return false;
    }
    const current = target.current!;
    const turnId = target.turnId!;
    this.pendingSteps += 1;
    this.mailbox.sending(target.sessionId, messageId);
    let answer: Promise<boolean>;
    try {
      answer = current.session.message(this.messageInput(messageId));
    } catch {
      answer = Promise.resolve(false);
    }
    void answer
      .catch(() => false)
      .then((accepted) => this.answered(target, { messageId, turnId, accepted }));
    return true;
  }

  private answered(
    target: SessionRun,
    answer: { messageId: string; turnId: string; accepted: boolean },
  ): void {
    const { messageId, turnId, accepted } = answer;
    this.pendingSteps -= 1;
    // An answer after its turn was stopped, or after run.stopped, is dropped unlogged (D27).
    const turn = this.log.state.turns.get(turnId);
    if (this.finalProduced || this.log.state.stopped !== undefined || turn?.outcome === 'aborted') {
      this.mailbox.answered(messageId, true);
      return;
    }
    this.mailbox.answered(messageId, accepted);
    if (accepted) this.emit({ type: 'message.delivered', messageId });
    else this.deliver(target);
    // An unanswered message kept the run from quiet: a turn that ended meanwhile could not end it, so this does.
    this.settle();
  }

  /** The wake: a new turn through `turn()`, its input the waiting messages; 1 step plus one per message (D4, D27). */
  private wake(target: SessionRun): void {
    const messageIds = this.mailbox.takeAll(target.sessionId);
    if (!this.fits(1 + messageIds.length)) {
      this.mailbox.restore(target.sessionId, messageIds);
      void this.stopAtCap();
      return;
    }
    const current = target.current!;
    this.startTurn(target, false);
    for (const messageId of messageIds) this.emit({ type: 'message.delivered', messageId });
    if (this.end !== null) {
      // The log failed while it logged the wake: no turn is started (D29).
      this.finishTurn(target, { usage: zeroUsage, cost: { source: 'unknown' } });
      return;
    }
    target.active = true;
    current.session.turn(composeInput(messageIds.map((id) => this.messageInput(id))));
  }

  /** A session with no live harness session, reached by a message: resumed on its own cell (RFC §13, D29 S2). */
  private resumeOnMessage(target: SessionRun): void {
    const carried = this.mailbox.takeAll(target.sessionId);
    const items: HarnessInput[] = [
      ...carried.map((id) => this.messageInput(id)),
      ...target.notices,
    ];
    target.notices = [];
    this.startSession(target, { input: composeInput(items), carried });
  }

  // ---- Stoppable ----

  private target(session: SessionRun): StopTarget {
    const current = session.current;
    return {
      harnessSession: current !== null && !current.over ? current.session : null,
      markStopped: () => {
        session.interrupted = true;
        this.cancelRetry(session);
      },
      killed: () => this.killed(session),
    };
  }

  targets(): StopTarget[] {
    return [...this.runs].filter((s) => s.active).map((s) => this.target(s));
  }

  abortHandlers(): void {
    this.handlers.abort(new AgentError('aborted', `run ${this.runId} is stopping`));
  }

  /** After `kill()`: a turn that never confirmed, or an attempt in flight, is logged aborted (D6, D27). */
  private killed(session: SessionRun): void {
    const current = session.current;
    if (current !== null && !current.over) {
      current.over = true;
      if (current.acknowledged)
        this.finishTurn(session, { usage: zeroUsage, cost: { source: 'unknown' } });
      else {
        const error = new AgentError('aborted', 'killed before the acknowledgement');
        this.recordFailure(session, current.attempt, error);
        this.pendingSteps -= current.steps;
        this.attempted(session, current.attempt, { outcome: 'error', error });
        current.open();
        session.current = null;
      }
    }
    this.markIdle(session);
  }

  hasActive(): boolean {
    for (const session of this.runs) if (session.active) return true;
    return false;
  }

  whenIdle(): Promise<void> {
    if (!this.hasActive()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private markIdle(session: SessionRun): void {
    session.active = false;
    if (this.hasActive()) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Quiet: no session active and no message undelivered to a session that is not terminal (D4). */
  private settle(): void {
    if (this.end !== null || this.hasActive()) return;
    const terminal = this.log.state.terminal;
    if (this.mailbox.undelivered((sessionId) => !terminal.has(sessionId))) return;
    void this.quiet();
  }

  /** The top session's last result is validated once, here (D12). */
  private async quiet(): Promise<void> {
    const top = this.top;
    if (this.options.output !== undefined) {
      const check = checkOutput(this.options.output, top.lastResult ?? { text: '' });
      if (!check.ok) {
        await stopRun(this, {
          timeoutMs: defaults.stopTimeoutMs,
          outcome: 'error',
          error: new AgentError('invalid_output', check.message),
        });
        return;
      }
      top.lastResult = { text: top.lastResult?.text ?? '', output: check.value };
    }
    await stopRun(this, { timeoutMs: 0, outcome: 'done' });
  }

  /** Calls `close()` once per harness session; the promise settles when it has, never rejecting (D20). */
  private close(session: SessionRun, harnessSession: HarnessSession): Promise<void> {
    const known = this.closed.get(harnessSession);
    if (known !== undefined) return known;
    let closing: Promise<void>;
    try {
      closing = harnessSession.close();
    } catch (error) {
      closing = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const settled = closing.then(
      () => undefined,
      (error: unknown) =>
        this.emit({
          type: 'session.closeFailed',
          ...this.origin(session),
          error: error instanceof Error ? error.message : String(error),
        }),
    );
    this.closed.set(harnessSession, settled);
    this.closes.push(settled);
    return settled;
  }

  async finish(wait: StopWait): Promise<void> {
    const end = this.end!;
    // A submit in flight is waited for, by a stop past its timeout and by a kill, `mediaFailMs` at most: a job the
    // provider accepted is logged ahead of `run.stopped`. A done run then waits for its jobs, `mediaWaitMs` at most,
    // which a kill, or a later stop once its `timeoutMs` passes, cuts short. No job is cancelled.
    // A run with no job ends without a turn of the event loop here, so its end keeps the order it had before jobs.
    if (this.jobs.held) this.leftOpen = await this.jobs.end(end, wait);
    this.stoppedLogged = true;
    this.emit({
      type: 'run.stopped',
      outcome: end.outcome,
      ...(end.error ? { error: end.error.info() } : {}),
    });
    for (const session of this.runs) {
      if (session.current !== null) void this.close(session, session.current.session);
    }
    // The final event waits for every close() (D20); a later close() joins the wait.
    await settleAll(this.closes);
    // Then each harness's end(), once every session is closed (D16, D29).
    await Promise.all([...this.harnesses.values()].map((harness) => this.endHarness(harness)));
    this.produceFinal(end);
  }

  /** Calls the harness's `end()` once; the promise never rejects: a failure is logged as `close()`'s is (D20). */
  private async endHarness(harness: Harness): Promise<void> {
    if (harness.end === undefined) return;
    try {
      await harness.end();
    } catch (error) {
      this.emit({
        type: 'session.closeFailed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private produceFinal(fixed: RunEnd): void {
    // A log that could not be written ends the run in error whatever end was fixed, `run.stopped` included (D29).
    const end: RunEnd =
      this.logError === undefined ? fixed : { outcome: 'error', error: this.logError };
    const { usage, cost } = this.totals();
    if (end.outcome === 'done') {
      const result = this.top.lastResult ?? { text: '' };
      this.stream.push({
        type: 'done',
        text: result.text,
        ...(result.output === undefined ? {} : { output: result.output }),
        usage,
        cost,
        ...(this.leftOpen.openJobs.length > 0 ? { openJobs: this.leftOpen.openJobs } : {}),
        ...(this.leftOpen.pendingFiles.length > 0
          ? { pendingFiles: this.leftOpen.pendingFiles }
          : {}),
      });
    } else {
      const error = end.error ?? new AgentError('aborted', `run ${this.runId} ${end.outcome}`);
      // A session's own error carries its attempts and skips; any other end, the run's (RFC §10).
      const owner = this.errorOf.get(error);
      const attempts = owner?.failures ?? this.failures;
      const resets = owner?.skips ?? this.skips;
      this.stream.push({
        type: 'error',
        kind: error.kind,
        message: error.message,
        attempts: [...attempts],
        ...(resets.length > 0 ? { resets: perHarness(resets) } : {}),
      });
    }
    this.finalProduced = true;
    inProgress.delete(this.runId);
    this.stream.end();
    this.resolveFinished();
  }

  /**
   * The run's usage and cost: a USD sum only when every turn has one, else unknown (D17). A turn whose error said
   * no model request left, and named no cost, is not a paid attempt and is no part of the sum (decision 22).
   */
  private totals(): { usage: Usage; cost: Cost } {
    const all = [...this.log.state.turns.values()];
    const turns = all.filter((turn) => turn.sent !== false || turn.cost?.usd !== undefined);
    const usage = all.reduce<Usage>(
      (sum, turn) => ({
        input: sum.input + (turn.usage?.input ?? 0),
        cached: sum.cached + (turn.usage?.cached ?? 0),
        output: sum.output + (turn.usage?.output ?? 0),
      }),
      zeroUsage,
    );
    const known = turns.length > 0 && turns.every((turn) => turn.cost?.usd !== undefined);
    // A job's known cost counts; an open job, or one whose cost is unknown, makes the run's cost unknown.
    const jobsUsd = this.jobs.usd();
    const cost: Cost =
      known && jobsUsd !== undefined
        ? {
            usd: turns.reduce((sum, turn) => sum + (turn.cost?.usd ?? 0), jobsUsd),
            // The provider's own figure only when every turn's is and no job, whose cost is priced, adds to it.
            source:
              jobsUsd === 0 && turns.every((turn) => turn.cost?.source === 'reported')
                ? 'reported'
                : 'estimated',
          }
        : { source: 'unknown' };
    return { usage, cost };
  }

  // ---- our tools ----

  private async callTool(
    session: SessionRun,
    call: ToolCall,
    opened: Promise<void>,
  ): Promise<ToolResult> {
    // A call is output: one made before the core has applied its attempt's acknowledgement waits for it, or for
    // the attempt's end. A call from an attempt that is no longer the session's current one is refused.
    await opened;
    const turnId = session.turnId;
    if (this.finalProduced || turnId === null || session.current?.opened !== opened) {
      return { ok: false, text: 'the turn has ended' };
    }
    this.emit({
      type: 'tool.calling',
      sessionId: session.sessionId,
      callId: call.callId,
      tool: call.name,
    });
    // No handler runs unrecorded: a call whose tool.calling did not reach the log is refused (D7, D29).
    if (this.log.writeError !== undefined) {
      return { ok: false, text: 'the run is stopping: its event log could not be written' };
    }
    const began = Date.now();
    const result = await this.runHandler(session, call);
    // A late result is decided by its turn: dropped once the turn is logged finished (D7).
    const turn = this.log.state.turns.get(turnId);
    if (turn !== undefined && !turn.finished) {
      this.emit({
        type: 'tool.called',
        callId: call.callId,
        ok: result.ok,
        ms: Date.now() - began,
      });
    }
    return result;
  }

  private async runHandler(session: SessionRun, call: ToolCall): Promise<ToolResult> {
    const tool = this.setup.tools.find((candidate) => candidate.name === call.name);
    if (tool === undefined) return { ok: false, text: `unknown tool '${call.name}'` };
    const args = checkArgs(tool.input, call.args);
    if (!args.ok) return { ok: false, text: args.message };
    const context: CoreContext = {
      signal: this.handlers.signal,
      sessionId: session.sessionId,
      callId: call.callId,
      [ORCHESTRATION]: this,
    };
    try {
      const value = await tool.handler(args.value, context);
      const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
      return { ok: true, text };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  }

  // ---- imageTools and the job_* tools ----

  imageCreate(from: string, args: unknown, callId: string): Promise<unknown> {
    this.running();
    const session = this.known(from);
    return this.jobs.imageCreate(session.sessionId, args, callId);
  }

  jobList(): unknown {
    return this.jobs.jobList();
  }

  jobRead(_from: string, args: unknown): unknown {
    return this.jobs.jobRead(args);
  }

  jobWait(_from: string, args: unknown): Promise<unknown> {
    return this.jobs.jobWait(args);
  }

  jobCancel(_from: string, args: unknown): Promise<unknown> {
    this.running();
    return this.jobs.jobCancel(args);
  }

  // ---- sessionTools and taskTools (RFC §11) ----

  private known(sessionId: unknown): SessionRun {
    const session = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined;
    if (session === undefined) throw refused(`unknown session ${String(sessionId)}`);
    return session;
  }

  /** Nothing new once the run begins to end (D27). */
  private running(): void {
    if (this.end !== null) throw new Error('run is stopping');
  }

  /**
   * Starts each item's child in parallel and answers once every item has settled: acknowledged, refused at creation,
   * or left with no cell, entry N answering item N; a tool error only when no item was acknowledged. A call pending
   * when the run stops never returns (D26, D29 S1, S12).
   */
  async sessionCreate(from: string, args: unknown, callId: string): Promise<unknown> {
    this.running();
    const creator = this.known(from);
    const items = (args as { sessions: Record<string, unknown>[] }).sessions;
    if (items.length === 0) throw refused('sessions is empty: pass at least one');
    const children: SessionRun[] = [];
    const entries = items.map((item, index): Promise<CreateEntry> => {
      const plan = planChild(this.setup, creator, item);
      if ('refusal' in plan) return Promise.resolve({ error: plan.refusal });
      const child = this.fresh(
        {
          model: plan.model,
          tooling: plan.tooling,
          parentId: creator.sessionId,
          prompt: plan.prompt,
          attempts: plan.attempts,
        },
        { callId, item: index },
      );
      children.push(child);
      return new Promise<CreateEntry>((resolve) => {
        child.settle = resolve;
      });
    });
    // Each child starts at once, the cap checked per start (D27).
    for (const child of children)
      this.startSession(child, { input: child.plan.prompt!, carried: [] });
    const sessions = await Promise.all(entries);
    if (this.end !== null) return never();
    if (!sessions.some((entry) => 'session_id' in entry))
      throw new Error(JSON.stringify({ sessions }));
    return { sessions };
  }

  /**
   * Sends each message; one to a session that must be resumed to take it waits for that resume, and a failed resume
   * is the call's error, its sentence (D29 S2, S11). An `error` session takes no message: its sentence (S4).
   */
  async sessionMessage(from: string, args: unknown): Promise<unknown> {
    this.running();
    const sender = this.known(from);
    const items = (args as { messages: { session_id: unknown; text: string }[] }).messages;
    if (items.length === 0) throw refused('messages is empty: pass at least one');
    const targets = items.map((item) => {
      const target = this.known(item.session_id);
      const terminal = this.log.state.terminal.get(target.sessionId);
      if (terminal !== undefined) throw new Error(errorSentence(target.sessionId, terminal));
      return { target, text: item.text };
    });
    const waits: Promise<string | undefined>[] = [];
    const messageIds = targets.map(({ target, text }) => {
      const resuming =
        target.retry === null &&
        (target.current === null ? !target.active : !target.current.acknowledged);
      if (resuming) {
        waits.push(
          new Promise((resolve) => target.waiters.push({ from: sender.sessionId, done: resolve })),
        );
      }
      return this.send(sender, { to: target.sessionId, text });
    });
    const errors = (await Promise.all(waits)).filter((error) => error !== undefined);
    if (errors.length > 0) throw new Error(errors.join(' '));
    return { message_ids: messageIds };
  }

  sessionList(from: string, args: unknown): unknown {
    const parent = (args as { parent_session_id?: string }).parent_session_id;
    if (parent !== undefined) this.known(parent);
    const sessions = [...this.sessions.values()].filter(
      (session) => parent === undefined || session.plan.parentId === parent,
    );
    return {
      sessions: sessions.map((session) =>
        sessionView(session, { state: this.log.state, caller: from, full: false }),
      ),
    };
  }

  sessionRead(from: string, args: unknown): unknown {
    const sessions = (args as { session_ids: unknown[] }).session_ids.map((id) => this.known(id));
    return {
      sessions: sessions.map((session) =>
        sessionView(session, { state: this.log.state, caller: from, full: true }),
      ),
    };
  }

  taskCreate(from: string, args: unknown): unknown {
    return taskCreate(this.tasks, from, args);
  }

  taskUpdate(from: string, args: unknown): unknown {
    return taskUpdate(this.tasks, from, args);
  }

  taskRead(_from: string, args: unknown): unknown {
    return taskRead(this.tasks, args);
  }

  taskList(_from: string, args: unknown): unknown {
    return taskList(this.tasks, args);
  }

  taskLog(from: string, args: unknown): unknown {
    return taskLog(this.tasks, from, args);
  }
}
