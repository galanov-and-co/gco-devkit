// The recording `fetch` for fal (D3): it keeps each request the fal adapter sent with the reply it got, or the
// connection failure it met, as the frames the replay double plays (tests/contract/replay/fal.ts). No
// `Authorization` value is kept, only whether the request carried one. Bytes are not kept, only their number: an
// output's, and the upload's, whose SHA-256 is kept too. Every link fal hands out (the upload's slot and file, the
// signed link, an output's URL) is replaced by a placeholder, the same one wherever the same link appears: in the
// reply that named it, in a request's URL, its body, and, encoded, its query. A signed link's token and an upload's
// address so never reach a recording, and the replay still sees each link go where it went.
import { createHash } from 'node:crypto';

import { thrownEnd } from '../contract/record.js';
import {
  KEYED_HOSTS,
  PLACEHOLDER_PREFIX,
  type FalFrame,
  type FalRequest,
} from '../contract/replay/fal.js';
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
  /** Each link outside fal's API a reply or a request named, by the placeholder that stands for it. */
  let links = new Map<string, string>();
  const placeholder = (url: string): string => {
    let known = links.get(url);
    if (known === undefined) {
      known = `${PLACEHOLDER_PREFIX}link-${String(links.size)}`;
      links.set(url, known);
    }
    return known;
  };
  /** A URL on fal's API, with each known link in its query, encoded, replaced by its placeholder. */
  const keyedUrl = (url: string): string => {
    let out = url;
    for (const [link, known] of links)
      out = out.split(encodeURIComponent(link)).join(encodeURIComponent(known));
    return out;
  };
  /** A URL as a recording keeps it: fal's API with its query's links replaced, any other a placeholder. */
  const urlOf = (url: string): string => {
    const host = URL.canParse(url) ? new URL(url).hostname : '';
    if (KEYED_HOSTS.includes(host) || host === 'docs.fal.ai') return keyedUrl(url);
    return placeholder(url);
  };
  /** A JSON value with every https URL as `urlOf` keeps it. */
  const redacted = (value: unknown): unknown => {
    if (typeof value === 'string') return value.startsWith('https://') ? urlOf(value) : value;
    if (Array.isArray(value)) return value.map(redacted);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [name, redacted(inner)]),
    );
  };
  const recording: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const raw = new Uint8Array(await request.clone().arrayBuffer());
    const headers = Object.fromEntries(
      [...request.headers].filter(([name]) => name !== 'authorization').sort(),
    );
    const json = (request.headers.get('content-type') ?? '').includes('application/json');
    const body =
      raw.length === 0
        ? {}
        : json
          ? { body: redacted(JSON.parse(new TextDecoder().decode(raw))) }
          : { bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex') };
    const kept: FalRequest = {
      method: request.method,
      url: urlOf(request.url),
      headers,
      keyed: request.headers.has('authorization'),
      ...body,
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
      links = new Map();
    },
  };
}
