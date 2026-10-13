// The Worker's outbound service, on the Node side of the `workerd` tests (vitest.workers.config.ts): every request
// a test's `fetch` sends leaves `workerd` through it. It plays a recording's frames, as
// tests/contract/replay/pi-server.ts does on Node, and logs each request as it left the Worker, so a test reads
// what the Worker's own `fetch` put on the wire.
//
// A test loads its frames with `POST https://replay.test/load` and reads the log with `GET https://replay.test/log`.
// One state for the whole run: only tests/workers/run.workers.test.ts sends requests, one case at a time, and
// tests/unit/workers-outbound.unit.test.ts fails when another file under tests/workers/ names the service.
import { Response, type Request } from 'miniflare';

import { conversationOf, type PiFrame } from '../../../agent/tests/contract/replay/pi-server.js';

export const CONTROL = 'https://replay.test';

/** A request as it left the Worker. */
export interface Outbound {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface OutboundLog {
  readonly requests: readonly Outbound[];
  /** The frames no request has taken. */
  readonly unplayed: number;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** A body that is sent and then left open: a response the client must cut. */
function held(body: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (body !== '') controller.enqueue(new TextEncoder().encode(body));
    },
  });
}

export function replayOutbound(): (request: Request) => Promise<Response> {
  let frames: readonly PiFrame[] = [];
  let taken = new Set<number>();
  let requests: Outbound[] = [];

  const control = (path: string, text: string): Response => {
    if (path === '/load') {
      frames = JSON.parse(text) as PiFrame[];
      taken = new Set();
      requests = [];
      return Response.json({ loaded: frames.length });
    }
    if (path === '/log')
      return Response.json({
        requests,
        unplayed: frames.length - taken.size,
      } satisfies OutboundLog);
    return new Response(`no control at ${path}`, { status: 404 });
  };

  return async (request) => {
    const url = new URL(request.url);
    const text = await request.text();
    if (url.origin === CONTROL) return control(url.pathname, text);

    const body = parse(text);
    requests.push({
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body,
    });
    const conversation = conversationOf(body);
    const index = frames.findIndex(
      (frame, i) => !taken.has(i) && conversationOf(frame.request.body) === conversation,
    );
    const frame = frames[index];
    if (frame === undefined || !('response' in frame))
      return Response.json(
        { error: { message: `no frame left for a request to ${url.pathname}`, code: 500 } },
        { status: 500 },
      );
    taken.add(index);
    const { status, headers, complete } = frame.response;
    return new Response(complete === false ? held(frame.response.body) : frame.response.body, {
      status,
      headers: {
        'content-type': status === 200 ? 'text/event-stream' : 'application/json',
        ...headers,
      },
    });
  };
}
