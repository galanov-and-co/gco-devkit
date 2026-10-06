// The recording `fetch` for fal's queue (D3): it keeps each request the fal adapter sent with the reply it got, or
// the connection failure it met, as the frames the replay double plays (tests/contract/replay/fal.ts). No
// `Authorization` value is kept, only whether the request carried one; an output's bytes are not kept, only their
// number; an output's URL, public on fal's CDN, is replaced by a placeholder in the reply that named it and in the
// download that followed.
import { thrownEnd } from '../contract/record.js';
import { KEYED_HOSTS, type FalFrame, type FalRequest } from '../contract/replay/fal.js';
import { signalOf, withSignal } from '../fake/request-signal.js';

/** The response headers a recording keeps: the reply's type, and what a cost and a request are read from. */
const KEPT_RESPONSE = ['content-type', 'x-fal-billable-units', 'x-fal-request-id'];

export interface FalRecorder {
  readonly fetch: typeof fetch;
  /** The requests since the last `reset()`, in the order they were sent. */
  frames(): FalFrame[];
  reset(): void;
}

const isJson = (headers: Headers): boolean =>
  (headers.get('content-type') ?? '').includes('application/json');

export function falRecorderOn(inner: typeof fetch): FalRecorder {
  let frames: FalFrame[] = [];
  /** Each output URL a reply named, by the placeholder that stands for it. */
  let outputs = new Map<string, string>();
  const placeholder = (url: string): string => {
    let known = outputs.get(url);
    if (known === undefined) {
      known = `https://v3.fal.media/files/recorded/output-${String(outputs.size)}.png`;
      outputs.set(url, known);
    }
    return known;
  };
  /** A reply's body with every URL outside fal's API replaced by its placeholder. */
  const redacted = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (!value.startsWith('https://')) return value;
      const host = new URL(value).hostname;
      return KEYED_HOSTS.includes(host) || host === 'docs.fal.ai' ? value : placeholder(value);
    }
    if (Array.isArray(value)) return value.map(redacted);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [name, redacted(inner)]),
    );
  };
  const recording: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.clone().text();
    const headers = Object.fromEntries(
      [...request.headers].filter(([name]) => name !== 'authorization').sort(),
    );
    const kept: FalRequest = {
      method: request.method,
      url: outputs.get(request.url) ?? request.url,
      headers,
      keyed: request.headers.has('authorization'),
      ...(text === '' ? {} : { body: JSON.parse(text) as unknown }),
    };
    // The frame takes its place when the request is sent, so frames keep the order of the requests.
    const at = frames.length;
    const mine = frames;
    mine.push({ request: kept, thrown: { end: 'throw', message: 'no reply was recorded' } });
    let response: Response;
    try {
      response = await inner(request, withSignal(signalOf(input, init)));
    } catch (error) {
      const end = thrownEnd(error);
      if (end.end === 'throw') mine[at] = { request: kept, thrown: end };
      throw error;
    }
    const responseHeaders = Object.fromEntries(
      KEPT_RESPONSE.map((name) => [name, response.headers.get(name)] as const).filter(
        (pair): pair is [string, string] => pair[1] !== null,
      ),
    );
    if (isJson(response.headers)) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      mine[at] = {
        request: kept,
        response: {
          status: response.status,
          headers: responseHeaders,
          ...(body === undefined ? {} : { body: redacted(body) }),
        },
      };
    } else {
      const bytes = (await response.clone().arrayBuffer()).byteLength;
      mine[at] = {
        request: kept,
        response: { status: response.status, headers: responseHeaders, bytes },
      };
    }
    return response;
  };
  return {
    fetch: recording,
    frames: () => structuredClone(frames),
    reset: () => {
      frames = [];
      outputs = new Map();
    },
  };
}
