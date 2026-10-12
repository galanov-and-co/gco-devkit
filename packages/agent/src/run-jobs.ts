// A run's jobs (P1, decision 14): the job table, polled in the background on the schedule, `job.submitted` and
// `job.finished`, the files kept in the run folder, `image_create` and the `job_*` tools, the table rebuilt on a
// continue, and the run's end: a submit in flight waited for, the done run's wait, and no cancel. Generic over kind:
// the provider is the job core's (src/jobs.ts).
import type { AgentSetup } from './agent.js';
import type { Cost, MediaKind, MediaOutput } from './contracts.js';
import { defaults } from './declarations/defaults.js';
import { AgentError, type ErrorInfo } from './errors.js';
import type { EventDraft } from './events.js';
import {
  agentError,
  checkStart,
  heldFromId,
  MEDIA_KINDS,
  pollJob,
  cancelJob,
  PollSchedule,
  submitOnCells,
  type HeldJob,
  type Polled,
} from './jobs.js';
import type { RunState } from './log.js';
import { refused } from './orchestration.js';
import type { Attempt } from './routing.js';
import { readInside, type RunFolder } from './run-folder.js';
import type { RunEnd, StopWait } from './stop.js';

/** The category a session's `image_create` submits on: the only image category. */
export const IMAGE_CATEGORY = 'image-high';

/** What the table needs of the run it belongs to. */
export interface JobsHost {
  readonly setup: AgentSetup;
  readonly folder: RunFolder;
  readonly state: RunState;
  emit(draft: EventDraft): void;
  /** Aborted once the run begins to end. */
  readonly signal: AbortSignal;
  /** Throws once the run begins to end: no submit starts then. */
  running(): void;
}

interface Entry {
  readonly held: HeldJob;
  /** Its number in the table, from 1: its files' names carry it. */
  readonly n: number;
  readonly schedule: PollSchedule;
  /** The poll's final answer, once there is one. */
  final?: Exclude<Polled, { status: 'in_progress' }>;
  /** The files kept in the run folder, once all are. */
  files?: readonly string[];
  /** The files the provider no longer holds. */
  filesError?: ErrorInfo;
  /** `job.finished` is in the log: nothing is left to do. */
  logged: boolean;
  /** The last failed poll's error, cleared by a poll that answered. */
  lastError?: ErrorInfo;
  /** Cuts the wait before the next poll: a `job_wait` restarts the schedule. */
  restart?: () => void;
}

const TYPE_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

const kindOfId = (id: string): MediaKind | undefined =>
  MEDIA_KINDS.find((kind) => id.startsWith(`${kind}.`));

/** The table's job of an id the log holds, for any kind. Throws `invalid`, naming what is missing. */
export function heldFromLog(setup: AgentSetup, id: string): HeldJob {
  const kind = kindOfId(id);
  if (kind === undefined)
    throw new AgentError('invalid', `the log holds a job id ${id} of no kind`);
  return heldFromId(setup, kind, id);
}

/** `work`, given up when `signal` aborts: its rejection then is the signal's reason. */
async function raced<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // A file given up on may still fail later: that failure is nobody's.
  work.catch(() => undefined);
  let ended: () => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    ended = () => reject(signal.reason as Error);
  });
  if (signal.aborted) ended();
  signal.addEventListener('abort', ended, { once: true });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', ended);
  }
}

/** One job as a `job_*` tool answers it. */
interface JobView {
  job_id: string;
  kind: MediaKind;
  status: 'in_progress' | 'finished' | 'failed';
  files?: readonly string[];
  files_pending?: true;
  files_error?: ErrorInfo;
  cost?: Cost;
  error?: ErrorInfo;
  last_error?: ErrorInfo;
}

export class RunJobs {
  private readonly table = new Map<string, Entry>();
  /** The polling loops' signal: aborted on any end but `done`, after the done run's wait. */
  private readonly polling = new AbortController();
  /** The submits in flight: the run's end waits for each, so a job the provider accepted is logged. */
  private readonly submitting = new Set<Promise<unknown>>();
  /** Called whenever a job's entry changes. */
  private readonly listeners = new Set<() => void>();

  constructor(private readonly host: JobsHost) {}

  /** The table rebuilt from the log: its finished jobs as they ended, its open ones polled again (P1). */
  restore(): void {
    for (const [jobId, logged] of this.host.state.jobs) {
      // A continue whose job no harness of this agent reaches was refused before the run began.
      const held = heldFromLog(this.host.setup, jobId);
      const entry = this.add(held);
      if (logged.finished === undefined) continue;
      const { status, cost, error, files, filesError } = logged.finished;
      entry.final =
        status === 'failed'
          ? { status, cost, error: error ?? { kind: 'unknown', message: 'failed' } }
          : { status, cost, files: [] };
      entry.files = files;
      if (filesError !== undefined) entry.filesError = filesError;
      entry.logged = true;
    }
    for (const entry of this.table.values()) if (!entry.logged) void this.loop(entry);
  }

  private add(held: HeldJob): Entry {
    const entry: Entry = {
      held,
      n: this.table.size + 1,
      schedule: new PollSchedule(),
      logged: false,
    };
    this.table.set(held.id, entry);
    return entry;
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Whether nothing is left to do for the job: final and logged, its files kept or gone. */
  private settled = (entry: Entry): boolean => entry.logged;

  // ---- the background loop ----

  /** Polls an open job until it is final and its files are kept, on the schedule; the first poll is at once. */
  private async loop(entry: Entry): Promise<void> {
    const signal = this.polling.signal;
    let wait = 0;
    while (!signal.aborted && !entry.logged) {
      if (wait > 0) await this.nap(entry, wait, signal);
      if (signal.aborted) return;
      let retryAfterMs: number | undefined;
      if (entry.final === undefined) {
        try {
          const polled = await pollJob(entry.held, signal);
          delete entry.lastError;
          if (polled.status === 'in_progress') retryAfterMs = polled.retryAfterMs;
          else {
            entry.final = polled;
            if (polled.status === 'finished') retryAfterMs = polled.retryAfterMs;
          }
        } catch (thrown) {
          if (signal.aborted) return;
          const error = agentError(thrown);
          entry.lastError = error.info();
          retryAfterMs = error.retryAfterMs;
        }
        this.changed();
      }
      if (entry.final !== undefined) await this.keep(entry, signal);
      if (signal.aborted) return;
      wait = entry.schedule.after(retryAfterMs);
    }
  }

  /** The wait before the next poll; a restart cuts it to the schedule's first wait. */
  private nap(entry: Entry, ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const end = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', end);
        delete entry.restart;
        resolve();
      };
      timer = setTimeout(end, ms);
      signal.addEventListener('abort', end, { once: true });
      entry.restart = () => {
        clearTimeout(timer);
        timer = setTimeout(end, entry.schedule.after());
      };
    });
  }

  /** Keeps a final job's files in the run folder, then logs `job.finished`; a failed download waits for the next cycle. */
  private async keep(entry: Entry, signal: AbortSignal): Promise<void> {
    const final = entry.final!;
    if (final.status === 'finished' && entry.files === undefined) {
      const kept: string[] = [];
      try {
        for (const [index, output] of final.files.entries())
          kept.push(await this.download(entry, { output, index: index + 1 }, signal));
        entry.files = kept;
      } catch (thrown) {
        if (signal.aborted) return;
        const error = agentError(thrown);
        // A file the provider no longer holds is never tried again (P1).
        if (error.kind !== 'invalid') return;
        entry.files = [];
        entry.filesError = error.info();
      }
    }
    if (signal.aborted) return;
    this.host.emit({
      type: 'job.finished',
      jobId: entry.held.id,
      status: final.status,
      ...(final.status === 'finished' ? { files: entry.files ?? [] } : { error: final.error }),
      cost: final.cost,
      ...(entry.filesError === undefined ? {} : { filesError: entry.filesError }),
    });
    entry.logged = true;
    this.changed();
  }

  private async download(
    entry: Entry,
    file: { readonly output: MediaOutput; readonly index: number },
    signal: AbortSignal,
  ): Promise<string> {
    const { output, index } = file;
    const { adapter, access } = entry.held.slot;
    const data = await raced(
      adapter.fetchFile(access, entry.held.ref, { file: output, signal }),
      signal,
    );
    const ext = TYPE_EXT[output.type] ?? 'bin';
    try {
      return this.host.folder.write(
        `${entry.held.kind}-${String(entry.n)}-${String(index)}.${ext}`,
        data,
      );
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new AgentError('unknown', `the job's file could not be written: ${reason}`, { cause });
    }
  }

  // ---- image_create ----

  /** `image_create`: one job submitted on the image category for the calling session; answers its id at once. */
  async imageCreate(sessionId: string, args: unknown, callId: string): Promise<unknown> {
    const { setup, folder } = this.host;
    this.host.running();
    const { prompt, images, size } = args as {
      prompt: string;
      images?: string[];
      size?: string | { width: number; height: number };
    };
    const references: (Uint8Array | URL)[] = [];
    // Links are checked before any file is read: only `https:` passes, as it is (P3).
    for (const [index, reference] of (images ?? []).entries()) {
      if (!/^[a-z][a-z0-9+.-]*:/i.test(reference)) continue;
      let link: URL | undefined;
      try {
        link = new URL(reference);
      } catch {
        link = undefined;
      }
      if (link?.protocol !== 'https:')
        throw refused(`reference ${String(index + 1)} is a link, and only https links are taken`);
    }
    // A path is read only from where the session works, or from the run's folder, where its own files are.
    const folders = [setup.workDir?.() ?? folder.path, folder.path] as const;
    for (const reference of images ?? []) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) {
        references.push(new URL(reference));
        continue;
      }
      let data: Uint8Array | undefined;
      try {
        data = await readInside(setup.files, reference, {
          folders,
          maxBytes: defaults.mediaReferenceBytes,
          signal: this.host.signal,
        });
      } catch {
        // The run began to end while the file was read: no submit starts then.
        throw new Error('run is stopping');
      }
      // One sentence for every path that cannot be used, so the answer says nothing of what is there.
      if (data === undefined) throw refused(`${reference} cannot be used as a reference`);
      references.push(data);
    }
    const options = {
      input: {
        prompt,
        ...(images === undefined ? {} : { images: references }),
        ...(size === undefined ? {} : { size }),
      },
      model: IMAGE_CATEGORY,
      signal: this.host.signal,
    };
    let cells;
    try {
      cells = checkStart(setup, 'image', options);
    } catch (error) {
      throw refused(agentError(error).message);
    }
    // The read's end and this line are turns apart, and the run may have begun to end in one of them. Nothing is
    // awaited from here until the submit is in `submitting`.
    this.host.running();
    const submit = submitOnCells({ kind: 'image', cells }, options, {
      attempted: (attempt, error) => this.attempted(callId, attempt, error),
    }).then((submitted) => {
      const { held, meta } = submitted;
      this.host.emit({ type: 'job.submitted', jobId: held.id, meta, sessionId });
      const entry = this.add(held);
      if (!this.polling.signal.aborted) void this.loop(entry);
      return held.id;
    });
    this.submitting.add(submit);
    let jobId: string;
    try {
      jobId = await submit;
    } catch (thrown) {
      throw new Error(JSON.stringify({ error: agentError(thrown).info() }));
    } finally {
      this.submitting.delete(submit);
    }
    return { job_id: jobId, kind: 'image' };
  }

  private attempted(callId: string, attempt: Attempt, error?: AgentError): void {
    this.host.emit({
      type: 'model.attempted',
      callId,
      ...(attempt.category === undefined ? {} : { category: attempt.category }),
      harness: attempt.harness,
      model: attempt.model,
      ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
      ...(error ? { outcome: 'error', error: error.info() } : { outcome: 'ok' }),
    });
  }

  // ---- the job_* tools ----

  private entries(args: unknown): Entry[] {
    const ids = (args as { job_ids: string[] }).job_ids;
    return ids.map((id) => {
      const entry = this.table.get(id);
      if (entry === undefined) throw refused(`unknown job ${id}`);
      return entry;
    });
  }

  private view(entry: Entry): JobView {
    const base = { job_id: entry.held.id, kind: entry.held.kind };
    const final = entry.final;
    if (final === undefined)
      return {
        ...base,
        status: 'in_progress',
        ...(entry.lastError === undefined ? {} : { last_error: entry.lastError }),
      };
    if (final.status === 'failed')
      return { ...base, status: 'failed', error: final.error, cost: final.cost };
    return {
      ...base,
      status: 'finished',
      files: entry.files ?? [],
      ...(entry.files === undefined ? { files_pending: true as const } : {}),
      ...(entry.filesError === undefined ? {} : { files_error: entry.filesError }),
      cost: final.cost,
    };
  }

  jobList(): unknown {
    return {
      jobs: [...this.table.values()].map((entry) => {
        const { job_id, kind, status } = this.view(entry);
        return { job_id, kind, status };
      }),
    };
  }

  jobRead(args: unknown): unknown {
    return { jobs: this.entries(args).map((entry) => this.view(entry)) };
  }

  /** Returns when every job named is settled, `timeoutMs` passes (cap `mediaWaitMs`), or the run stops. */
  async jobWait(args: unknown): Promise<unknown> {
    const entries = this.entries(args);
    const asked = (args as { timeoutMs?: number }).timeoutMs;
    const timeoutMs = Math.min(asked ?? defaults.mediaWaitMs, defaults.mediaWaitMs);
    // Each wait starts the schedule again: the next poll of each job named is `mediaPollMs` away (P1).
    for (const entry of entries) {
      entry.schedule.restart();
      entry.restart?.();
    }
    await this.until(() => entries.every(this.settled), {
      ms: timeoutMs,
      signal: this.host.signal,
    });
    return { jobs: entries.map((entry) => this.view(entry)) };
  }

  async jobCancel(args: unknown): Promise<unknown> {
    const entries = this.entries(args);
    const sent = await Promise.all(
      entries.map((entry) =>
        cancelJob(entry.held).then(
          () => ({ job_id: entry.held.id, kind: entry.held.kind, cancel: 'sent' }),
          (error: unknown) => ({
            job_id: entry.held.id,
            kind: entry.held.kind,
            error: agentError(error).info(),
          }),
        ),
      ),
    );
    return { jobs: sent };
  }

  /** Resolves once `done()` holds, `also` settles, `ms` passes or `signal` aborts. Leaves no timer or listener. */
  private until(
    done: () => boolean,
    end: {
      readonly ms: number;
      readonly signal?: AbortSignal | undefined;
      readonly also?: Promise<unknown>;
    },
  ): Promise<void> {
    const { ms, signal, also } = end;
    if (done() || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.listeners.delete(check);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const check = (): void => {
        if (done()) finish();
      };
      const timer = setTimeout(finish, ms);
      this.listeners.add(check);
      signal?.addEventListener('abort', finish, { once: true });
      void also?.then(finish);
    });
  }

  // ---- the run's end ----

  /** Whether the run has a job or a submit in flight: a run with neither has nothing to wait for at its end. */
  get held(): boolean {
    return this.table.size > 0 || this.submitting.size > 0;
  }

  /**
   * The run's end (P1): waits for each submit in flight, `mediaFailMs` at most, so a job the provider accepted is
   * logged; for a done run, waits for every job to be final and its files kept, `mediaWaitMs` at most, a kill or
   * a later stop's `timeoutMs` cutting it short; then stops polling. Cancels nothing. Resolves with the jobs still
   * open and those whose files are pending.
   */
  async end(
    fixed: RunEnd,
    wait: StopWait,
  ): Promise<{ openJobs: string[]; pendingFiles: string[] }> {
    if (this.submitting.size > 0) {
      const inFlight = Promise.allSettled([...this.submitting]);
      await this.until(() => false, { ms: defaults.mediaFailMs, also: inFlight });
    }
    if (fixed.outcome === 'done')
      await this.until(() => [...this.table.values()].every(this.settled), {
        ms: defaults.mediaWaitMs,
        signal: wait.cut,
      });
    this.polling.abort(new AgentError('aborted', 'the run ended'));
    const openJobs: string[] = [];
    const pendingFiles: string[] = [];
    for (const entry of this.table.values()) {
      if (entry.logged) continue;
      (entry.final === undefined ? openJobs : pendingFiles).push(entry.held.id);
    }
    return { openJobs, pendingFiles };
  }

  /** The jobs' cost: undefined when a job is open or its cost unknown, else the sum of their USD. */
  usd(): number | undefined {
    let sum = 0;
    for (const entry of this.table.values()) {
      const usd = entry.final?.cost.usd;
      if (usd === undefined) return undefined;
      sum += usd;
    }
    return sum;
  }
}
