// fal's replay double (D3): a `fetch` that plays a case's recorded exchanges with fal (the upload, its sign request,
// the queue and the downloads) in the order they were made. The fal adapter is the package's own `fetch` calls, so the
// double stands where the network does and nothing else is replaced. Each request must be the recording's next one,
// by method, URL, body (a JSON body by value, the upload's bytes by their number and SHA-256) and the headers the
// recording keeps, and must carry the replay's key where the live one carried the owner's; anything else is a problem
// the suite fails the case on.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { signalOf } from '../../fake/request-signal.js';
import type { MediaSent } from '../cases/case.js';
import { RECORDINGS_DIR, type RecordingEnd } from '../record.js';

/** What a recording names its vendor: fal's HTTP API, which has no package and no version of its own. */
export const FAL_VENDOR = 'fal queue API';
export const FAL_VERSION = 'https://queue.fal.run';

/** The key a replay passes as its own. */
export const RECORDED_KEY = 'recorded-key';

/**
 * The hosts a request carries the key to: the queue, storage (the upload's initiate) and the sign and pricing API.
 * The upload's `PUT` and an output's download, on any other host, carry none.
 */
export const KEYED_HOSTS = ['queue.fal.run', 'rest.fal.ai', 'api.fal.ai'];

/** Where a recording's stand-ins for fal's file links live: an upload's, a signed link, an output's. */
export const PLACEHOLDER_PREFIX = 'https://v3.fal.media/files/recorded/';

export interface FalRequest {
  readonly method: string;
  readonly url: string;
  /** The headers the recording keeps, never `Authorization`; `keyed` says whether the request carried it. */
  readonly headers: Readonly<Record<string, string>>;
  readonly keyed: boolean;
  /** A JSON body, by value. */
  readonly body?: unknown;
  /** Any other body (the upload's bytes): its size and SHA-256, never the bytes. */
  readonly bytes?: number;
  readonly sha256?: string;
}

export interface FalResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** A JSON reply's body. */
  readonly body?: unknown;
  /** Any other reply: its size. Its bytes are not kept; a replay answers a non-empty one with a one-pixel PNG. */
  readonly bytes?: number;
}

export type FalFrame =
  | { readonly request: FalRequest; readonly response: FalResponse }
  | { readonly request: FalRequest; readonly thrown: Extract<RecordingEnd, { end: 'throw' }> };

export interface FalReplay {
  readonly fetch: typeof fetch;
  sent(): MediaSent[];
  /** Each request that was not the recording's next one, and why. */
  problems(): string[];
  /** The recorded requests no request has asked for yet. */
  unplayed(): number;
  /** Every request as it arrived, its headers by value. */
  readonly requests: readonly { readonly url: string; readonly headers: Record<string, string> }[];
}

const STAND_IN = readFileSync(join(import.meta.dirname, '../../fixtures/pixel.png'));

/** The frames of `tests/contract/recordings/fal/<case>.json`, or why there are none. */
export function falFrames(
  caseName: string,
  dir = RECORDINGS_DIR,
): readonly FalFrame[] | { missing: string } {
  const file = join(dir, 'fal', `${caseName}.json`);
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { frames: FalFrame[] }).frames;
  } catch (error) {
    return { missing: `${file}: ${(error as Error).message}` };
  }
}

export function replayFetch(frames: readonly FalFrame[], key = RECORDED_KEY): FalReplay {
  const sent: MediaSent[] = [];
  const problems: string[] = [];
  const requests: { url: string; headers: Record<string, string> }[] = [];
  let next = 0;
  const replay: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const at = next++;
    const frame = frames[at];
    sent.push({ method: request.method, url: request.url });
    requests.push({ url: request.url, headers: Object.fromEntries([...request.headers].sort()) });
    const what = `request ${String(at)} (${request.method} ${request.url})`;
    if (frame === undefined) {
      problems.push(`${what}: the recording holds ${String(frames.length)} requests`);
      throw new TypeError('fetch failed: no recorded request is left');
    }
    const raw = new Uint8Array(await request.arrayBuffer());
    const differs = (name: string, got: unknown, recorded: unknown): void => {
      if (JSON.stringify(got) !== JSON.stringify(recorded))
        problems.push(`${what}: ${name} is not the recording's`);
    };
    differs('the method', request.method, frame.request.method);
    differs('the URL', request.url, frame.request.url);
    if (frame.request.sha256 === undefined) {
      const text = new TextDecoder().decode(raw);
      differs(
        'the body',
        text === '' ? undefined : (JSON.parse(text) as unknown),
        frame.request.body,
      );
    } else {
      differs(
        'the body',
        { bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex') },
        { bytes: frame.request.bytes, sha256: frame.request.sha256 },
      );
    }
    // Every header by value: the recorded ones, and the key where the live request carried one.
    const expected: Record<string, string> = {
      ...frame.request.headers,
      ...(frame.request.keyed ? { authorization: `Key ${key}` } : {}),
    };
    const byName = (headers: Iterable<[string, string]>): [string, string][] =>
      [...headers].sort(([a], [b]) => (a < b ? -1 : 1));
    differs('the headers', byName(request.headers), byName(Object.entries(expected)));
    if (signalOf(input, init)?.aborted) throw new DOMException('aborted', 'AbortError');
    if ('thrown' in frame) {
      throw new TypeError(frame.thrown.message, {
        cause: Object.assign(new Error(frame.thrown.message), { code: frame.thrown.code }),
      });
    }
    const { status, headers } = frame.response;
    // A 204 or 304 takes no body, and an empty reply is answered empty.
    if (frame.response.bytes !== undefined)
      return new Response(frame.response.bytes > 0 ? STAND_IN : null, { status, headers });
    return new Response(
      frame.response.body === undefined ? null : JSON.stringify(frame.response.body),
      { status, headers },
    );
  };
  return {
    fetch: replay,
    sent: () => [...sent],
    problems: () => [...problems],
    unplayed: () => Math.max(0, frames.length - next),
    requests,
  };
}
