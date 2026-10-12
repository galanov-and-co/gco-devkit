// The fake media provider (decision 15): a test-only adapter that serves `image` and `video` on scripted answers, so
// the job core's every rule runs on both kinds with no network. Each method has a list of answers, played in order
// with the last one repeating, and every call is kept. It imports nothing but the package's own modules, so the
// package's `./testing` export can carry it.
import { fromBase64Url, toBase64Url } from '../../src/base64url.js';
import type {
  MediaAccess,
  MediaAdapter,
  MediaJobRef,
  MediaKind,
  MediaOutput,
  MediaPoll,
  MediaRequest,
  ProviderDeclaration,
} from '../../src/contracts.js';
import { AgentError } from '../../src/errors.js';

/** The fake provider's declaration: it serves text, so a keyed harness may name it, and both media kinds. */
export const fakeMediaProvider = {
  id: 'fake-media',
  serves: ['text', 'image', 'video'],
  text: {
    protocol: 'openai-chat',
    flavour: 'test',
    baseUrl: 'http://127.0.0.1:9/v1',
    authScheme: 'bearer',
  },
} as const satisfies ProviderDeclaration;

/**
 * One answer: a value, an error to throw, `'never'` for a call that never settles whatever its signal does, or a
 * function that makes the answer when the call is made.
 */
export type Answer<T> =
  T | AgentError | 'never' | ((call: FakeMediaCall) => T | AgentError | Promise<T>);

export interface FakeMediaScript {
  /** What each submit answers; an accepted one gets the next job id. Default: accepted. */
  readonly submit?: readonly Answer<'accepted'>[];
  /** What each poll answers. Default: in progress. */
  readonly poll?: readonly Answer<MediaPoll>[];
  /** What each file fetch answers. Default: the four bytes of `FAKE_BYTES`. */
  readonly fetchFile?: readonly Answer<Uint8Array>[];
  /** What each cancel answers. Default: sent. */
  readonly cancel?: readonly Answer<'sent'>[];
  /** The kinds the adapter serves. Default: image and video. */
  readonly kinds?: readonly MediaKind[];
}

export type FakeMethod = 'submit' | 'poll' | 'fetchFile' | 'cancel';

export interface FakeMediaCall {
  readonly method: FakeMethod;
  /** `Date.now()` when the call was made. */
  readonly at: number;
  readonly key: string;
  readonly request?: MediaRequest;
  readonly job?: MediaJobRef;
  readonly file?: MediaOutput;
  readonly signal?: AbortSignal;
}

export interface FakeMedia {
  readonly adapter: MediaAdapter;
  readonly calls: FakeMediaCall[];
  of(method: FakeMethod): FakeMediaCall[];
  /** Holds every later call of `method` until `release()`. */
  hold(method: FakeMethod): { held: () => number; release: () => void };
}

export const FAKE_BYTES = new Uint8Array([1, 2, 3, 4]);

/** A finished answer with one file of `type` at `url`. */
export const finished = (
  url = 'https://files.example/out-1.png',
  usd: number | undefined = 0.04,
): MediaPoll => ({
  status: 'finished',
  files: [{ url, type: 'image/png', width: 8, height: 8 }],
  cost: usd === undefined ? { source: 'unknown' } : { usd, source: 'estimated' },
});

export const inProgress = (retryAfterMs?: number): MediaPoll => ({
  status: 'in_progress',
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
});

const ID_VERSION = '1';

export function createFakeMedia(script: FakeMediaScript = {}): FakeMedia {
  const calls: FakeMediaCall[] = [];
  const played: Record<FakeMethod, number> = { submit: 0, poll: 0, fetchFile: 0, cancel: 0 };
  const holds = new Map<FakeMethod, { open: boolean; waiting: (() => void)[] }>();
  let jobs = 0;

  async function answer<T>(
    list: readonly Answer<T>[] | undefined,
    fallback: T,
    call: FakeMediaCall,
  ): Promise<T> {
    calls.push(call);
    const hold = holds.get(call.method);
    if (hold !== undefined && !hold.open)
      await new Promise<void>((resolve) => hold.waiting.push(resolve));
    const replies = list ?? [fallback];
    const reply = replies[Math.min(played[call.method]++, replies.length - 1)];
    if (reply === 'never') return new Promise<T>(() => undefined);
    const made =
      typeof reply === 'function' ? await (reply as (c: FakeMediaCall) => T)(call) : reply;
    if (made instanceof AgentError) throw made;
    return made as T;
  }

  const keyOf = (access: MediaAccess): string => access.apiKey;

  const adapter: MediaAdapter = {
    kinds: script.kinds ?? ['image', 'video'],
    async submit(access, request) {
      await answer(script.submit, 'accepted' as const, {
        method: 'submit',
        at: Date.now(),
        key: keyOf(access),
        request,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      jobs += 1;
      return { endpoint: request.endpoint, providerJobId: `job-${String(jobs)}` };
    },
    poll(access, job, options) {
      return answer<MediaPoll>(script.poll, inProgress(), {
        method: 'poll',
        at: Date.now(),
        key: keyOf(access),
        job,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
    },
    fetchFile(access, job, options) {
      return answer(script.fetchFile, FAKE_BYTES, {
        method: 'fetchFile',
        at: Date.now(),
        key: keyOf(access),
        job,
        file: options.file,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    },
    async cancel(access, job) {
      await answer(script.cancel, 'sent' as const, {
        method: 'cancel',
        at: Date.now(),
        key: keyOf(access),
        job,
      });
    },
    encodeId(job) {
      return {
        v: ID_VERSION,
        payload: toBase64Url(JSON.stringify({ e: job.endpoint, j: job.providerJobId })),
      };
    },
    decodeId({ v, payload }) {
      if (v !== ID_VERSION)
        throw new AgentError('invalid', `version ${v} is not one this provider reads`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(fromBase64Url(payload));
      } catch {
        parsed = undefined;
      }
      const { e, j } = (parsed ?? {}) as { e?: unknown; j?: unknown };
      if (typeof e !== 'string' || typeof j !== 'string')
        throw new AgentError('invalid', 'the payload names no job');
      return { endpoint: e, providerJobId: j };
    },
  };

  return {
    adapter,
    calls,
    of: (method) => calls.filter((call) => call.method === method),
    hold(method) {
      const hold = { open: false, waiting: [] as (() => void)[] };
      holds.set(method, hold);
      return {
        held: () => hold.waiting.length,
        release: () => {
          hold.open = true;
          for (const go of hold.waiting.splice(0)) go();
        },
      };
    },
  };
}
