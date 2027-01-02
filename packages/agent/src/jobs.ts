// The media job core: a job's id, `get(id)`, `status()`, `wait()` with its poll schedule,
// `cancel()`, the age rule, and the submit before acceptance with its move to the next cell. Generic over kind and
// provider: the provider is whatever adapter the registry carries for the harness's provider, and the core never reads
// a URL, a header or a provider's status names.
import type { AgentSetup } from './agent.js';
import type {
  Cost,
  MediaAccess,
  MediaAdapter,
  MediaInput,
  MediaJobRef,
  MediaKind,
  MediaOutput,
  MediaPoll,
} from './contracts.js';
import { defaults, retryWait } from './declarations/defaults.js';
import { AgentError, PollFailure, SubmitUnanswered, type ErrorInfo } from './errors.js';
import type { ModelChoice } from './events.js';
import { categoryKind, movesOn, resolve, type Attempt } from './routing.js';

const invalid = (message: string): AgentError => new AgentError('invalid', message);

export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'video'];

/** What a job's start takes: an input and a model, and a signal that ends the call before its submit is sent. */
export interface MediaJobOptions {
  /** Generic: the provider maps it to the endpoint's own fields. */
  readonly input: MediaInput;
  /** A media category, or an exact `{ harness, id, effort }`, sent as it is. */
  readonly model: ModelChoice;
  /** Ends an upload, or the call before its submit is sent; never a submit in flight, which is waited for. */
  readonly signal?: AbortSignal;
}

export type ImageOptions = MediaJobOptions;
export type VideoOptions = MediaJobOptions;

/** What a job's id carries, and on the object a start returned, the category and the exact submission time. */
export interface JobMeta {
  readonly provider: string;
  readonly endpoint: string;
  readonly providerJobId: string;
  /** The routing category, on the job a start returned when one was asked for. */
  readonly category?: string;
  /** ISO 8601: exact on the job a start returned, the id's whole seconds on one from `get(id)`. */
  readonly submittedAt: string;
}

/** One output of a finished image job. `bytes()` fetches it, given up at no byte for `mediaFailMs`. */
export interface ImageFile {
  readonly url: string;
  readonly type: string;
  readonly width?: number;
  readonly height?: number;
  bytes(options?: { readonly signal?: AbortSignal }): Promise<Uint8Array>;
}

/** One output of a finished video job. */
export interface VideoFile extends ImageFile {
  readonly durationS?: number;
}

/** A job's state: in progress, with the most recent poll's error after a wait's timeout if that poll failed, or final. */
export type JobState<F> =
  | { readonly status: 'in_progress'; readonly lastError?: ErrorInfo }
  | { readonly status: 'finished'; readonly files: readonly F[]; readonly cost: Cost }
  | { readonly status: 'failed'; readonly error: ErrorInfo; readonly cost: Cost };

export interface Job<F> {
  readonly id: string;
  readonly kind: MediaKind;
  readonly meta: JobMeta;
  /** One poll. A poll that fails, gets no reply or is ended by its signal rejects, and the job stays in progress. */
  status(options?: { readonly signal?: AbortSignal }): Promise<JobState<F>>;
  /**
   * Polls until the job is final. A failed poll does not end it; it rejects only on its signal. At `timeoutMs`
   * (default `mediaWaitMs`) it resolves in progress, with the last failed poll's error if any.
   */
  wait(options?: {
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<JobState<F>>;
  /** One cancel request. The job stays in progress until the provider's next final answer. */
  cancel(): Promise<void>;
}

export type ImageJob = Job<ImageFile>;
export type VideoJob = Job<VideoFile>;

/** An adapter with the key its calls take: one declared harness's, for that adapter's provider. */
export interface MediaSlot {
  readonly provider: string;
  readonly adapter: MediaAdapter;
  readonly access: MediaAccess;
}

/** A job as the core holds it: its id, kind, slot, the adapter's job, and its submission time in ms. */
export interface HeldJob {
  readonly id: string;
  readonly kind: MediaKind;
  readonly slot: MediaSlot;
  readonly ref: MediaJobRef;
  readonly submittedMs: number;
}

/** One poll's answer as the core keeps it: in progress, or final with the error as data. */
export type Polled =
  | { readonly status: 'in_progress'; readonly retryAfterMs?: number }
  | {
      readonly status: 'finished';
      readonly files: readonly MediaOutput[];
      readonly cost: Cost;
      readonly retryAfterMs?: number;
    }
  | { readonly status: 'failed'; readonly error: ErrorInfo; readonly cost: Cost };

// ---- the slot a provider's calls go through ----

/** The adapter the agent made for `provider` and a declared harness's key for it, or the reason there is none. */
export function slotFor(setup: AgentSetup, provider: string): MediaSlot | string {
  const adapter = setup.media.get(provider);
  const inBuild =
    setup.registry.media !== undefined && Object.hasOwn(setup.registry.media, provider);
  if (!inBuild) return `provider ${provider} is not in this build`;
  for (const entry of setup.harnesses.values()) {
    if (
      entry.access.kind === 'apiKey' &&
      entry.access.provider === provider &&
      adapter !== undefined
    )
      return { provider, adapter, access: { apiKey: entry.access.apiKey } };
  }
  return `no harness of this agent is on provider ${provider}`;
}

// ---- the id ----

const ID = /^(image|video)\.([a-z0-9-]+)\.([0-9a-z]+)\.([0-9a-z]+)\.([A-Za-z0-9_-]+)$/;

/** The job's id: `<kind>.<provider>.<submitted>.<v>.<payload>`, `submitted` in Unix seconds, base36. */
function idOf(job: Omit<HeldJob, 'id'>): string {
  const { kind, slot, ref, submittedMs } = job;
  const { v, payload } = slot.adapter.encodeId(ref);
  const id = `${kind}.${slot.provider}.${Math.floor(submittedMs / 1000).toString(36)}.${v}.${payload}`;
  if (!ID.test(id) || id.length > defaults.mediaJobIdChars)
    throw new AgentError('unknown', `provider ${slot.provider} gave a job no valid id`);
  return id;
}

/** The job an id names, for `kind`. Synchronous, with no request; throws `invalid`. */
export function heldFromId(setup: AgentSetup, kind: MediaKind, id: unknown): HeldJob {
  if (typeof id !== 'string' || id.length > defaults.mediaJobIdChars)
    throw invalid(`not a job id: ids are at most ${String(defaults.mediaJobIdChars)} characters`);
  const parts = ID.exec(id);
  if (parts === null) throw invalid('not a job id');
  const [, idKind, provider, submitted, v, payload] = parts as unknown as [
    string,
    MediaKind,
    string,
    string,
    string,
    string,
  ];
  if (idKind !== kind) throw invalid(`the id is of a ${idKind} job, not of a ${kind} one`);
  const slot = slotFor(setup, provider);
  if (typeof slot === 'string') throw invalid(slot);
  let ref: MediaJobRef;
  try {
    ref = slot.adapter.decodeId({ v, payload });
  } catch (error) {
    if (error instanceof AgentError) throw invalid(error.message);
    throw invalid('the id names no job its provider reads');
  }
  return { id, kind, slot, ref, submittedMs: parseInt(submitted, 36) * 1000 };
}

// ---- one poll, and the age rule ----

const CLOSED: Polled = {
  status: 'failed',
  error: { kind: 'unknown', message: 'the provider no longer answers for this job' },
  cost: { source: 'unknown' },
};

/** Whatever was thrown, as the package's error: a provider's own kind kept, anything else `unknown`. */
export const agentError = (thrown: unknown): AgentError =>
  thrown instanceof AgentError
    ? thrown
    : new AgentError('unknown', thrown instanceof Error ? thrown.message : String(thrown));

const abortedBy = (signal: AbortSignal): AgentError => {
  const reason: unknown = signal.reason;
  return reason instanceof AgentError && reason.kind === 'aborted'
    ? reason
    : new AgentError('aborted', 'the call was ended by its signal');
};

/** How `bounded` ends a call: its bound in ms, the error the bound rejects with, and the caller's signal. */
export interface Bound {
  readonly ms: number;
  readonly onBound: () => AgentError;
  readonly signal?: AbortSignal | undefined;
}

/**
 * `work` raced against `signal` and a bound of `ms`: the signal rejects with `aborted`, the bound with `onBound()`,
 * each aborting the signal handed to `work`. Leaves no timer.
 */
export function bounded<T>(work: (signal: AbortSignal) => Promise<T>, bound: Bound): Promise<T> {
  const { ms, onBound, signal } = bound;
  if (signal?.aborted) return Promise.reject(abortedBy(signal));
  const inner = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', ended);
    };
    const ended = (): void => {
      done();
      const error = abortedBy(signal!);
      inner.abort(error);
      reject(error);
    };
    const timer = setTimeout(() => {
      done();
      const error = onBound();
      inner.abort(error);
      reject(error);
    }, ms);
    signal?.addEventListener('abort', ended, { once: true });
    let started: Promise<T>;
    try {
      started = work(inner.signal);
    } catch (error) {
      started = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    void (async (): Promise<void> => {
      try {
        const value = await started;
        done();
        resolve(value);
      } catch (error) {
        done();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

const old = (job: HeldJob): boolean =>
  Date.now() - job.submittedMs > defaults.mediaJobMaxAgeS * 1000;

/**
 * One poll of `job`, bounded by `mediaFailMs`. Resolves the answer, the age rule applied: a job older than
 * `mediaJobMaxAgeS` whose read was answered, not finally and not with a 401, 403 or 429, closes `failed`.
 * Rejects with the poll's failure, or `aborted` on the signal; a read with no reply or ended by its signal leaves
 * any job in progress.
 */
export async function pollJob(job: HeldJob, signal?: AbortSignal): Promise<Polled> {
  const { adapter, access } = job.slot;
  let answer: MediaPoll;
  try {
    answer = await bounded((inner) => adapter.poll(access, job.ref, { signal: inner }), {
      ms: defaults.mediaFailMs,
      onBound: () =>
        new PollFailure(
          'transient',
          `the provider gave no reply in ${String(defaults.mediaFailMs / 1000)} s`,
          { replied: false },
        ),
      signal,
    });
  } catch (thrown) {
    const error = agentError(thrown);
    const answered = error instanceof PollFailure && error.replied;
    if (answered && error.kind !== 'auth' && error.kind !== 'limit' && old(job)) return CLOSED;
    throw error;
  }
  if (answer.status === 'in_progress') return old(job) ? CLOSED : answer;
  if (answer.status === 'failed')
    return { status: 'failed', error: answer.error.info(), cost: answer.cost };
  return answer;
}

// ---- the schedule ----

/** The wait before each poll after the first: `mediaPollMs` doubling to `mediaPollMaxMs`. */
export class PollSchedule {
  private next: number = defaults.mediaPollMs;

  /** The wait after a poll: the schedule's, or the adapter's `retryAfterMs` when longer, up to `RETRY_AFTER_MAX_MS`. */
  after(retryAfterMs?: number): number {
    const wait = retryWait(this.next, retryAfterMs);
    this.next = Math.min(this.next * 2, defaults.mediaPollMaxMs);
    return wait;
  }

  restart(): void {
    this.next = defaults.mediaPollMs;
  }
}

/** A wait an abort ends at once, rejecting with the signal's reason, and leaving no timer. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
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

/** One cancel request, bounded by `mediaFailMs`. */
export function cancelJob(job: HeldJob): Promise<void> {
  return bounded(() => job.slot.adapter.cancel(job.slot.access, job.ref), {
    ms: defaults.mediaFailMs,
    onBound: () =>
      new AgentError(
        'transient',
        `the cancel got no reply in ${String(defaults.mediaFailMs / 1000)} s`,
      ),
  });
}

// ---- the job object ----

function fileOf(job: HeldJob, output: MediaOutput): VideoFile {
  return {
    url: output.url,
    type: output.type,
    ...(output.width === undefined ? {} : { width: output.width }),
    ...(output.height === undefined ? {} : { height: output.height }),
    ...(output.durationS === undefined ? {} : { durationS: output.durationS }),
    bytes: (options) =>
      job.slot.adapter.fetchFile(job.slot.access, job.ref, {
        file: output,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),
  };
}

function stateOf(job: HeldJob, polled: Polled): JobState<VideoFile> {
  if (polled.status === 'in_progress') return { status: 'in_progress' };
  if (polled.status === 'failed') return polled;
  return {
    status: 'finished',
    files: polled.files.map((output) => fileOf(job, output)),
    cost: polled.cost,
  };
}

const TIMEOUT = Symbol('timeout');

function jobObject(job: HeldJob, meta: JobMeta): Job<VideoFile> {
  return {
    id: job.id,
    kind: job.kind,
    meta,
    status: async (options) => stateOf(job, await pollJob(job, options?.signal)),
    async wait(options) {
      const caller = options?.signal;
      if (caller?.aborted) throw abortedBy(caller);
      const deadline = new AbortController();
      const timer = setTimeout(
        () => deadline.abort(TIMEOUT),
        options?.timeoutMs ?? defaults.mediaWaitMs,
      );
      const signal =
        caller === undefined ? deadline.signal : AbortSignal.any([caller, deadline.signal]);
      const schedule = new PollSchedule();
      let lastError: ErrorInfo | undefined;
      try {
        for (;;) {
          let retryAfterMs: number | undefined;
          try {
            const polled = await pollJob(job, signal);
            lastError = undefined;
            if (polled.status !== 'in_progress') return stateOf(job, polled);
            retryAfterMs = polled.retryAfterMs;
          } catch (thrown) {
            if (signal.aborted) throw thrown;
            const error = agentError(thrown);
            lastError = error.info();
            retryAfterMs = error.retryAfterMs;
          }
          await sleep(schedule.after(retryAfterMs), signal);
        }
      } catch (thrown) {
        if (caller?.aborted) throw abortedBy(caller);
        if (deadline.signal.aborted)
          return lastError === undefined
            ? { status: 'in_progress' }
            : { status: 'in_progress', lastError };
        throw thrown;
      } finally {
        clearTimeout(timer);
      }
    },
    cancel: () => cancelJob(job),
  };
}

// ---- the submit, before acceptance ----

/** A cell a job may be submitted on: its attempt, and the slot its harness's key reaches. */
interface MediaCell {
  readonly attempt: Attempt;
  readonly slot: MediaSlot;
}

/**
 * The cells a job of `kind` tries, in order: a media category resolved as a text one is, or an exact model. A text
 * category, a harness on no provider whose adapter this build carries, and an adapter that does not serve `kind` are
 * refused before anything is sent. Throws `invalid`.
 */
function mediaCells(setup: AgentSetup, kind: MediaKind, model: ModelChoice): MediaCell[] {
  if (typeof model !== 'string' && (typeof model !== 'object' || (model as unknown) === null))
    throw invalid(`${kind}() needs a model: a media category, or { harness, id, effort }`);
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
    const access = setup.harnesses.get(attempt.harness)!.access;
    if (access.kind !== 'apiKey')
      throw invalid(`${attempt.harness} is not on a provider that serves ${kind}`);
    const slot = slotFor(setup, access.provider);
    if (typeof slot === 'string') throw invalid(`${attempt.harness}: ${slot}`);
    if (!slot.adapter.kinds.includes(kind))
      throw invalid(`provider ${slot.provider} does not serve ${kind}`);
    return { attempt, slot };
  });
}

/** What a start takes beyond its options: a hook told each cell's outcome as it is known. */
export interface SubmitHooks {
  readonly attempted?: (attempt: Attempt, error?: AgentError) => void;
}

/** A job the provider accepted, with what its start knows. */
export interface Submitted {
  readonly held: HeldJob;
  readonly meta: JobMeta;
  readonly job: Job<VideoFile>;
}

/** The checks a start makes before anything is sent; each throws `invalid`. */
export function checkStart(
  setup: AgentSetup,
  kind: MediaKind,
  options: MediaJobOptions,
): MediaCell[] {
  const { input } = (options ?? {}) as { input?: unknown };
  if (typeof input !== 'object' || input === null) throw invalid(`${kind}() needs an input`);
  return mediaCells(setup, kind, (options as { model?: ModelChoice }).model!);
}

/**
 * Submits a job of `kind` on the first cell that accepts it. A failure moves to the
 * routing row's next cell only where a text attempt's would on a key and the submit was answered: one with no reply
 * to read may have been accepted. The signal is checked before each cell and handed to the adapter. The error that
 * ends the call lists every attempt, and carries `sent: false` only when no attempt sent a submit.
 */
export async function submitOnCells(
  start: { readonly kind: MediaKind; readonly cells: readonly MediaCell[] },
  options: MediaJobOptions,
  hooks: SubmitHooks = {},
): Promise<Submitted> {
  const { kind, cells } = start;
  const failed: { attempt: Attempt; error: AgentError }[] = [];
  const ending = (last: AgentError): AgentError => {
    const unsentAll = failed.every((entry) => entry.error.sent === false);
    return new AgentError(last.kind, last.message, {
      ...(last.reason === undefined ? {} : { reason: last.reason }),
      ...(last.resetsAt === undefined ? {} : { resetsAt: last.resetsAt }),
      ...(last.retryAfterMs === undefined ? {} : { retryAfterMs: last.retryAfterMs }),
      ...(unsentAll ? { sent: false } : {}),
      attempts: failed.map(({ attempt, error }) => ({
        harness: attempt.harness,
        model: attempt.model,
        ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
        error: error.info(),
      })),
      cause: last,
    });
  };
  for (const { attempt, slot } of cells) {
    if (options.signal?.aborted) {
      const error = abortedBy(options.signal);
      return Promise.reject(ending(new AgentError(error.kind, error.message, { sent: false })));
    }
    let ref: MediaJobRef;
    try {
      ref = await slot.adapter.submit(slot.access, {
        kind,
        endpoint: attempt.model,
        ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
        input: options.input,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (thrown) {
      const error = agentError(thrown);
      failed.push({ attempt, error });
      hooks.attempted?.(attempt, error);
      if (thrown instanceof SubmitUnanswered || !movesOn(error.kind, 'apiKey')) throw ending(error);
      continue;
    }
    hooks.attempted?.(attempt);
    const submittedMs = Date.now();
    const id = idOf({ kind, slot, ref, submittedMs });
    const held: HeldJob = { id, kind, slot, ref, submittedMs };
    const meta: JobMeta = {
      provider: slot.provider,
      endpoint: ref.endpoint,
      providerJobId: ref.providerJobId,
      ...(attempt.category === undefined ? {} : { category: attempt.category }),
      submittedAt: new Date(submittedMs).toISOString(),
    };
    return { held, meta, job: jobObject(held, meta) };
  }
  throw ending(failed.at(-1)?.error ?? invalid('no cell to submit the job on'));
}

/** The meta an id carries: no category, the submission time to the second. */
export function metaOf(held: HeldJob): JobMeta {
  return {
    provider: held.slot.provider,
    endpoint: held.ref.endpoint,
    providerJobId: held.ref.providerJobId,
    submittedAt: new Date(held.submittedMs).toISOString(),
  };
}

/** The job core's two doors per kind: start a job, and find one by its id. */
export function mediaJobs(setup: AgentSetup): {
  create(kind: MediaKind, options: MediaJobOptions): Promise<Job<VideoFile>>;
  get(kind: MediaKind, id: string): Job<VideoFile>;
} {
  return {
    async create(kind, options) {
      const cells = checkStart(setup, kind, options);
      return (await submitOnCells({ kind, cells }, options)).job;
    },
    get(kind, id) {
      const held = heldFromId(setup, kind, id);
      return jobObject(held, metaOf(held));
    },
  };
}

/** A job of `held` as the run's table rebuilds it. */
export const jobFor = (held: HeldJob, meta: JobMeta): Job<VideoFile> => jobObject(held, meta);
