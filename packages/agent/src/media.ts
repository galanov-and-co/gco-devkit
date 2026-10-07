// Media jobs in the core (RFC §17): the wait for a job a provider accepted, the steps a job takes in a run (submit
// on the first cell that accepts it, collect, copy the outputs into the run folder), and `image()`, a run that is
// one job. Generic terms only: the provider is whatever the registry carries for the harness's provider.
import type { AgentSetup, HarnessEntry, ImageOptions, Run } from './agent.js';
import { mediaContinueRefusal } from './continue.js';
import type {
  Cost,
  MediaAccess,
  MediaFile,
  MediaInput,
  MediaJob,
  MediaProvider,
  Usage,
} from './contracts.js';
import { defaults } from './declarations/defaults.js';
import { AgentError, MediaJobError, SubmitUnanswered, type AttemptError } from './errors.js';
import type { EventDraft, ModelChoice, RunStreamEvent } from './events.js';
import { RunLog, type JobState, type LogReplay } from './log.js';
import { EventQueue } from './queue.js';
import { categoryKind, movesOn, resolve, type Attempt } from './routing.js';
import { RunFolder } from './run-folder.js';
import { inProgress, runIdFor } from './run-ids.js';
import { stopRun, type RunEnd, type Stoppable, type StopWait } from './stop.js';

export interface CollectOptions {
  /** The key the provider's calls take. */
  readonly access: MediaAccess;
  /** The wait between two reads. */
  readonly pollMs: number;
  /** How long the reads may go without a reply before the job ends `transient`. */
  readonly failMs: number;
  /** Ends the wait: the collect rejects with the signal's reason. */
  readonly signal?: AbortSignal;
}

export interface Collected {
  readonly files: readonly MediaFile[];
  readonly cost: Cost;
}

/** A wait an abort ends at once, leaving no timer. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    // An abort that came before the wait began fires no event.
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const aborted = (): void => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

/**
 * Waits for a job and reads its result: the status every `pollMs` until it is completed, then the result. A read
 * that got no reply of the provider's is repeated at the same interval; the first such read at or after `failMs`
 * of them in a row ends the job `transient`, and any read that got a reply starts the count again. A failure the
 * provider's reply states rejects from that read, with no further one.
 */
export async function collectJob(
  provider: MediaProvider,
  job: MediaJob,
  options: CollectOptions,
): Promise<Collected> {
  const { access, pollMs, failMs, signal } = options;
  let failingSince: number | undefined;
  /**
   * Counts a read without a reply, sent at `sentAt`; throws once such reads have filled the window. The window is
   * counted from the sending of the first of them, so one read that was waited on for all of it ends the job.
   */
  const unanswered = (sentAt: number): void => {
    failingSince ??= sentAt;
    if (Date.now() - failingSince >= failMs)
      throw new AgentError(
        'transient',
        `the job's reads went without a reply for ${String(failMs / 1000)} s`,
      );
  };
  for (;;) {
    signal?.throwIfAborted();
    const sentAt = Date.now();
    const status = await provider.status(access, job, signal);
    if (status === 'completed') break;
    if (status === 'unreadable') unanswered(sentAt);
    else failingSince = undefined;
    await sleep(pollMs, signal);
  }
  failingSince = undefined;
  for (;;) {
    signal?.throwIfAborted();
    const sentAt = Date.now();
    const result = await provider.result(access, job, signal);
    if (result.read) return { files: result.files, cost: result.cost };
    unanswered(sentAt);
    await sleep(pollMs, signal);
  }
}

// ---- a job in a run ----

const invalid = (message: string): AgentError => new AgentError('invalid', message);

/** Whatever was thrown, as the package's error: a provider's own kind kept, anything else `unknown`. */
const agentError = (thrown: unknown): AgentError =>
  thrown instanceof AgentError
    ? thrown
    : new AgentError('unknown', thrown instanceof Error ? thrown.message : String(thrown));

/** The category a session's image tool generates on (RFC §17): the only media category. */
export const IMAGE_CATEGORY = 'image-high';

/** One cell a job may be submitted on: a declared harness's key, on the provider that serves the medium. */
export interface MediaCell {
  readonly attempt: Attempt;
  readonly provider: MediaProvider;
  readonly access: MediaAccess;
}

/** The media provider a harness's access reaches and its key, or undefined when it reaches none. */
function reach(setup: AgentSetup, entry: HarnessEntry): Omit<MediaCell, 'attempt'> | undefined {
  if (entry.access.kind !== 'apiKey') return undefined;
  const provider = setup.media.get(entry.access.provider);
  return provider === undefined ? undefined : { provider, access: { apiKey: entry.access.apiKey } };
}

/**
 * The cells an image job tries, in order (RFC §17): a media category resolved as a text one is, or an exact model.
 * A text category is refused by its kind, read from the table module, before resolution; a cell whose harness is
 * on no provider serving images is refused by name. Throws `invalid`.
 */
export function mediaCells(setup: AgentSetup, model: ModelChoice): MediaCell[] {
  if (typeof model === 'string' && categoryKind(setup.registry.table, model) === 'text')
    throw invalid(`${model} is a text category; use run()`);
  const attempts = resolve({
    routes: setup.registry.routes,
    declared: new Set(setup.harnesses.keys()),
    model,
    random: setup.random,
  });
  return attempts.map((attempt) => {
    // `resolve` returns only cells of declared harnesses.
    const reached = reach(setup, setup.harnesses.get(attempt.harness)!);
    if (reached === undefined)
      throw invalid(`${attempt.harness} is not on a provider that serves image`);
    return { attempt, ...reached };
  });
}

/** A job the provider accepted, with what its later calls take. */
export interface LiveJob {
  readonly job: MediaJob;
  readonly provider: MediaProvider;
  readonly access: MediaAccess;
}

/** What a job needs of the run it belongs to. */
export interface JobHost {
  emit(draft: EventDraft): void;
  /** Whether the run has begun to end: from then on no further cell is tried and no `job.finished` is logged. */
  ended(): boolean;
  /** Aborted when the run begins to end. */
  readonly signal: AbortSignal;
  readonly folder: RunFolder;
  /** The jobs submitted and not finished, which a stop cancels. */
  readonly live: Map<string, LiveJob>;
}

export interface SubmitOptions {
  readonly input: MediaInput;
  /** The session whose tool call the job is, when it is one. */
  readonly sessionId?: string;
  /** Told each cell's outcome as it is known. */
  readonly attempted?: (attempt: Attempt, error?: AgentError) => void;
}

/**
 * Submits a job on the first cell that accepts it, and logs `job.submitted` with the URLs the provider returned
 * before anything else is done with it. A failure moves to the next cell only where a text attempt's would and the
 * provider answered that it has not accepted the job: a submit that got no reply to read may have been accepted, so
 * it ends the submitting there. Nor does a failure move on once the run has begun to end. Resolves with the job, or
 * with the error of the cell it ended on.
 */
export async function submitJob(
  host: JobHost,
  cells: readonly MediaCell[],
  options: SubmitOptions,
): Promise<LiveJob | AgentError> {
  let error = invalid('no cell to submit the job on');
  for (const [index, cell] of cells.entries()) {
    const { attempt, provider, access } = cell;
    let job: MediaJob;
    try {
      job = await provider.submit(access, {
        endpoint: attempt.model,
        ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
        input: options.input,
      });
    } catch (thrown) {
      error = agentError(thrown);
      options.attempted?.(attempt, error);
      if (thrown instanceof SubmitUnanswered) break;
      if (host.ended() || !movesOn(error.kind, 'apiKey') || index === cells.length - 1) break;
      continue;
    }
    options.attempted?.(attempt);
    const live = { job, provider, access };
    host.live.set(job.jobId, live);
    host.emit({
      type: 'job.submitted',
      jobId: job.jobId,
      endpoint: job.endpoint,
      statusUrl: job.statusUrl,
      responseUrl: job.responseUrl,
      cancelUrl: job.cancelUrl,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    });
    return live;
  }
  return error;
}

/** A finished job: its files in the run folder and its cost, or its error with the cost its reply stated. */
export type JobEnd =
  | { readonly files: readonly string[]; readonly cost: Cost }
  | { readonly error: AgentError; readonly cost: Cost };

/**
 * Waits for a submitted job, copies its outputs into the run folder and logs `job.finished`. Resolves with the
 * job's end, or with undefined when the run began to end first: then nothing is logged, since the job has not
 * finished. Continuing a media run collects such a job; continuing an agent run does not collect the job a tool
 * submitted, whose URLs stay in its `job.submitted` event.
 */
export async function finishJob(host: JobHost, live: LiveJob): Promise<JobEnd | undefined> {
  const { job, provider, access } = live;
  let end: JobEnd;
  try {
    const collected = await collectJob(provider, job, {
      access,
      pollMs: defaults.mediaPollMs,
      failMs: defaults.mediaFailMs,
      signal: host.signal,
    });
    if (host.ended()) return undefined;
    end = { files: writeOutputs(host.folder, job, collected.files), cost: collected.cost };
  } catch (thrown) {
    if (host.ended()) return undefined;
    // A failure the provider's reply stated carries what that reply billed; any other end has no cost to read.
    end = {
      error: agentError(thrown),
      cost: thrown instanceof MediaJobError ? thrown.cost : { source: 'unknown' },
    };
  }
  host.live.delete(job.jobId);
  host.emit({
    type: 'job.finished',
    jobId: job.jobId,
    ...('error' in end
      ? { outcome: 'error', files: [], cost: end.cost, error: end.error.info() }
      : { outcome: 'done', files: end.files, cost: end.cost }),
  });
  return end;
}

function writeOutputs(folder: RunFolder, job: MediaJob, files: readonly MediaFile[]): string[] {
  try {
    return files.map((file) => folder.write(`${job.jobId}-${file.name}`, file.data));
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new AgentError('unknown', `the job's outputs could not be written: ${reason}`, {
      cause,
    });
  }
}

/**
 * One cancel request per job, whatever each is answered (RFC §17): a stop's, never a kill's. Each is sent at the
 * call; an abort of `signal` ends the wait for its reply.
 */
export async function cancelJobs(jobs: Iterable<LiveJob>, signal?: AbortSignal): Promise<void> {
  const replies = Promise.all(
    [...jobs].map(({ job, provider, access }) =>
      // A provider's `cancel` settles whatever the reply; this guards one that does not.
      provider.cancel(access, job).catch(() => undefined),
    ),
  );
  if (signal === undefined) return void (await replies);
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const end = (): void => {
      signal.removeEventListener('abort', end);
      resolve();
    };
    signal.addEventListener('abort', end, { once: true });
    void replies.then(end);
  });
}

// ---- image(): a run that is one job ----

interface CheckedImage {
  readonly runId: string;
  /** The cells a new job is submitted on; empty when the run has jobs to collect. */
  readonly cells: readonly MediaCell[];
  readonly input?: MediaInput;
  readonly replay?: LogReplay;
}

/** The provider a logged job is collected on: the first declared harness that reaches one. */
function collector(setup: AgentSetup): Omit<MediaCell, 'attempt'> | undefined {
  for (const entry of setup.harnesses.values()) {
    const reached = reach(setup, entry);
    if (reached !== undefined) return reached;
  }
  return undefined;
}

/** The checks `image()` makes before anything is logged or sent; each throws `invalid`. */
function checkImage(setup: AgentSetup, options: ImageOptions): CheckedImage {
  const runId = runIdFor(options.runId);
  const { model, input } = options as { model?: unknown; input?: unknown };
  let replay: LogReplay | undefined;
  if (setup.hasLog(runId) && setup.replayLog !== undefined) {
    replay = setup.replayLog(runId);
    const state = replay.replayed.state;
    const refusal = mediaContinueRefusal(runId, state, [...setup.harnesses.keys()]);
    if (refusal !== undefined) throw invalid(refusal);
    // A run with a submitted job is never submitted again, whatever the continue passes (RFC §17).
    if (state.jobs.size > 0) {
      const unfinished = [...state.jobs.values()].some((job) => job.finished === undefined);
      if (unfinished && collector(setup) === undefined)
        throw invalid(
          `run ${runId} cannot continue: no harness is on a provider that serves image`,
        );
      return { runId, cells: [], replay };
    }
    if (model === undefined && input === undefined)
      throw invalid(`run ${runId} has no job to collect: pass input and model to submit one`);
  } else if (options.runId !== undefined && model === undefined && input === undefined) {
    throw invalid(`run ${runId} has no log to continue: image() needs input and model`);
  }
  if (typeof model !== 'string' && (typeof model !== 'object' || model === null))
    throw invalid('image() needs a model: a media category, or { harness, id, effort }');
  if (typeof input !== 'object' || input === null) throw invalid('image() needs an input');
  return {
    runId,
    cells: mediaCells(setup, model as ModelChoice),
    input: input,
    ...(replay === undefined ? {} : { replay }),
  };
}

/** Starts a media run, or continues one that has a log. Configuration errors and refusals throw at once. */
export function startImage(setup: AgentSetup, options: ImageOptions): Run {
  const checked = checkImage(setup, options);
  const engine = new MediaEngine(setup, checked);
  inProgress.add(checked.runId);
  try {
    engine.begin();
  } catch (error) {
    // Nothing started: the id is free again, and the caller gets the real error (an unwritable log).
    inProgress.delete(checked.runId);
    throw error;
  }
  return {
    runId: checked.runId,
    stop: () => engine.stopping('stopped'),
    kill: () => engine.stopping('killed'),
    [Symbol.asyncIterator]: () => engine.stream[Symbol.asyncIterator](),
  };
}

const zeroUsage: Usage = { input: 0, cached: 0, output: 0 };

/** The sum of the jobs' costs: a USD sum only when every job has one, else unknown (D17). */
export function jobsCost(jobs: readonly JobState[]): Cost {
  const costs = jobs.map((job) => job.finished?.cost.usd);
  if (costs.length === 0 || costs.includes(undefined)) return { source: 'unknown' };
  return { usd: costs.reduce<number>((sum, usd) => sum + (usd ?? 0), 0), source: 'estimated' };
}

/**
 * One media run. It ends through the routine every run ends through (src/stop.ts), with no session to interrupt:
 * the routine fixes the end and aborts the signal the reads wait on, and `finish` waits for the work to notice. A
 * submit in flight is waited for, by a stop and by a kill, so that a job the provider's submit returns is logged
 * before the run ends; a stop then waits for its cancel's reply, a wait a kill ends. Each wait is as long as one
 * request at most.
 */
class MediaEngine implements Stoppable, JobHost {
  readonly stream = new EventQueue<RunStreamEvent>();
  readonly live = new Map<string, LiveJob>();
  readonly folder: RunFolder;
  readonly finished: Promise<void>;
  end: RunEnd | null = null;
  private readonly log: RunLog;
  private readonly runId: string;
  private readonly aborter = new AbortController();
  private readonly failures: AttemptError[] = [];
  private resolveFinished!: () => void;
  private working: Promise<unknown> = Promise.resolve();
  private finalProduced = false;
  /** `run.started` is logged: a failed append from here on fails the run instead of throwing from `image()`. */
  private begun = false;
  private logError: AgentError | undefined;

  constructor(
    private readonly setup: AgentSetup,
    private readonly checked: CheckedImage,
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
  }

  get signal(): AbortSignal {
    return this.aborter.signal;
  }

  ended(): boolean {
    return this.end !== null;
  }

  begin(): void {
    const replay = this.checked.replay;
    // The dropped lines moved aside and the file cut to its kept prefix before the first append.
    replay?.repair();
    this.emit({
      type: 'run.started',
      continued: replay !== undefined,
      kind: 'media',
      harnesses: [...this.setup.harnesses.values()].map((entry) => ({
        harness: entry.declaration.id,
        access: entry.method,
        ...(entry.access.kind === 'apiKey' ? { provider: entry.access.provider } : {}),
      })),
      tools: [],
      tooling: 'none',
    });
    const recovered = replay?.replayed.recovered;
    if (recovered) this.emit({ type: 'run.recovered', ...recovered });
    this.begun = true;
    const working = this.work();
    this.working = working;
    void working.then((end) => stopRun(this, { timeoutMs: 0, ...end }));
  }

  emit(draft: EventDraft): void {
    if (this.finalProduced) return;
    let event;
    try {
      event = this.log.append(draft);
    } catch (error) {
      if (!this.begun || error !== this.log.writeError) throw error;
      // A disk error is not the provider's: the run fails `unknown`, naming the log.
      const cause = error instanceof Error ? error.message : String(error);
      this.logError = new AgentError(
        'unknown',
        `the event log ${this.log.file ?? ''} could not be written: ${cause}`,
      );
      void stopRun(this, { timeoutMs: 0, outcome: 'error', error: this.logError });
      return;
    }
    if (this.log.writeError === undefined) this.stream.push(event);
  }

  /** The run's jobs, to their end: the logged ones collected, or a new one submitted and collected. */
  private async work(): Promise<RunEnd> {
    const pending = [...this.log.state.jobs].filter(([, job]) => job.finished === undefined);
    // `checkImage` refused a continue with a job to collect and no provider to collect it on.
    const reached = pending.length > 0 ? collector(this.setup)! : undefined;
    const lives: LiveJob[] = pending.map(([jobId, job]) => ({
      job: {
        jobId,
        endpoint: job.endpoint,
        statusUrl: job.statusUrl,
        responseUrl: job.responseUrl,
        cancelUrl: job.cancelUrl,
      },
      ...reached!,
    }));
    for (const live of lives) this.live.set(live.job.jobId, live);
    if (this.checked.cells.length > 0) {
      const submitted = await submitJob(this, this.checked.cells, {
        // `checkImage` returns cells only with an input.
        input: this.checked.input!,
        attempted: (attempt, error) => this.attempted(attempt, error),
      });
      if (submitted instanceof AgentError) return { outcome: 'error', error: submitted };
      lives.push(submitted);
    }
    await Promise.all(lives.map((live) => finishJob(this, live)));
    const failed = [...this.log.state.jobs.values()].find((job) => job.finished?.error);
    const info = failed?.finished?.error;
    return info === undefined
      ? { outcome: 'done' }
      : { outcome: 'error', error: new AgentError(info.kind, info.message) };
  }

  private attempted(attempt: Attempt, error?: AgentError): void {
    const cell = {
      harness: attempt.harness,
      model: attempt.model,
      ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
    };
    if (error) this.failures.push({ ...cell, error: error.info() });
    this.emit({
      type: 'model.attempted',
      ...(attempt.category === undefined ? {} : { category: attempt.category }),
      ...cell,
      ...(error ? { outcome: 'error', error: error.info() } : { outcome: 'ok' }),
    });
  }

  /** `run.stop()` and `run.kill()`: both end the waits at once; only a stop cancels (RFC §17). */
  stopping(outcome: 'stopped' | 'killed'): Promise<void> {
    const error = new AgentError('aborted', `run ${this.runId} ${outcome}`);
    return stopRun(this, { timeoutMs: 0, outcome, error }).catch(() => undefined);
  }

  abortHandlers(): void {
    this.aborter.abort(new AgentError('aborted', `run ${this.runId} is stopping`));
  }

  // A media run has no session: the routine finds nothing to interrupt or wait for.
  targets(): [] {
    return [];
  }

  hasActive(): boolean {
    return false;
  }

  whenIdle(): Promise<void> {
    return Promise.resolve();
  }

  async finish(wait: StopWait): Promise<void> {
    // `end` is fixed before the routine calls `finish`.
    const fixed = this.end!;
    // The reads end on the abort; a submit in flight is waited for, and a job it returns is logged.
    await this.working;
    if (fixed.outcome === 'stopped') await cancelJobs(this.live.values(), wait.killed);
    this.emit({
      type: 'run.stopped',
      outcome: fixed.outcome,
      ...(fixed.error ? { error: fixed.error.info() } : {}),
    });
    // A log that could not be written ends the run in error whatever end was fixed.
    const end: RunEnd =
      this.logError === undefined ? fixed : { outcome: 'error', error: this.logError };
    if (end.outcome === 'done') {
      const jobs = [...this.log.state.jobs.values()];
      this.stream.push({
        type: 'done',
        text: '',
        files: jobs.flatMap((job) => job.finished?.files ?? []),
        usage: zeroUsage,
        cost: jobsCost(jobs),
      });
    } else {
      const error = end.error ?? new AgentError('aborted', `run ${this.runId} ${end.outcome}`);
      this.stream.push({
        type: 'error',
        kind: error.kind,
        message: error.message,
        attempts: [...this.failures],
      });
    }
    this.finalProduced = true;
    inProgress.delete(this.runId);
    this.stream.end();
    this.resolveFinished();
  }
}
