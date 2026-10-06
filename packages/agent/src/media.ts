// Media jobs in the core (RFC §17, D23): the wait for a job a provider accepted. Generic terms only: the provider
// is whatever the registry carries for the harness's provider.
import type { Cost, MediaAccess, MediaFile, MediaJob, MediaProvider } from './contracts.js';
import { AgentError } from './errors.js';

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
  /** Counts a read without a reply; throws once they have filled the window. */
  const unanswered = (): void => {
    const now = Date.now();
    failingSince ??= now;
    if (now - failingSince >= failMs)
      throw new AgentError(
        'transient',
        `the job's reads went without a reply for ${String(failMs / 1000)} s`,
      );
  };
  for (;;) {
    signal?.throwIfAborted();
    const status = await provider.status(access, job, signal);
    if (status === 'completed') break;
    if (status === 'unreadable') unanswered();
    else failingSince = undefined;
    await sleep(pollMs, signal);
  }
  failingSince = undefined;
  for (;;) {
    signal?.throwIfAborted();
    const result = await provider.result(access, job, signal);
    if (result.read) return { files: result.files, cost: result.cost };
    unanswered();
    await sleep(pollMs, signal);
  }
}
