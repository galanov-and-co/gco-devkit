// Pi's replay tier (D3, D29 S5): a local OpenAI-compatible server playing a recording's fal responses, and the
// `fetch` that sends Pi's requests to it. A recording holds its chat requests in order, each with the SSE response
// it got or a throw frame for a request that failed at the connection. A throw frame's request goes to a closed
// port on `localhost`, so it fails with a real `ECONNREFUSED`, as the live trigger provoked it.
//
// Frames are played in order within a conversation, which a request names by its first user message: a run's
// sessions send their requests concurrently, so the order across conversations is not the recording's to fix. A
// response recorded cut (`complete: false`: the adapter aborted it) is played and then held open until the client
// goes. The server logs every request's headers and body.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';

import { signalOf, withSignal } from '../../fake/request-signal.js';
import { scrub } from '../scrub.js';

/** A request as recorded or as the server received it. */
export interface PiRequest {
  readonly method: string;
  /** The path under the endpoint's base URL, such as `/chat/completions`. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface PiResponse {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
  /** False when the adapter aborted the response before its end. */
  readonly complete?: boolean;
  /**
   * How many of the recording's requests had been sent when this response ended, when later ones had: the replay
   * keeps the response's finish until that many have arrived, so a run's sessions meet in the recorded order.
   */
  readonly after?: number;
}

/** One chat request of a recording: what was sent, and the response or the connection failure it met. */
export type PiFrame =
  | { readonly request: PiRequest; readonly response: PiResponse }
  | {
      readonly request: PiRequest;
      readonly throw: { readonly message: string; readonly code: string };
    };

export interface PiReplay {
  /** Sends a request to the server, or to a closed port when its frame is a throw. */
  readonly fetch: typeof fetch;
  /** Every request the server received, in arrival order. */
  readonly requests: PiRequest[];
  /** The frames no request has taken. */
  unplayed(): number;
  /** The recorded frame each request took, in arrival order: the index in the recording. */
  readonly played: number[];
  close(): Promise<void>;
}

const FRAME_HEADER = 'x-pi-replay-frame';
/** The SSE event that finishes a response: the first one naming a finish reason. */
const FINISH = /data: [^\n]*"finish_reason":"/;

/** The first user message of a chat body: what names its conversation across a run's requests. */
export function conversationOf(body: unknown): string {
  const messages = (body as { messages?: readonly { role?: string; content?: unknown }[] } | null)
    ?.messages;
  const first = messages?.find((message) => message.role === 'user');
  return JSON.stringify(scrub(first?.content ?? null));
}

/** The tool names the last chat request of `frames` offered the model: what the vendor reported for the session. */
export function observedTools(frames: readonly Pick<PiFrame, 'request'>[]): string[] {
  const body = frames.at(-1)?.request.body as
    { tools?: readonly { function?: { name?: string } }[] } | undefined;
  return (body?.tools ?? []).flatMap((tool) => tool.function?.name ?? []);
}

/**
 * A port on `localhost` nothing listens on, for a connection that must be refused. A fixed port below the
 * well-known boundary, not one the OS just gave out and took back: `listen(0)` is handed a port from the ephemeral
 * range, so another test worker's server could take a released one before it is used, and the request would then
 * reach a stranger instead of failing. It is not on `fetch`'s blocked-port list, which fails with no `ECONNREFUSED`.
 */
const REFUSED_PORT = 3;

/** `REFUSED_PORT`, once a connection to it was seen refused: a machine with a listener there fails loudly here. */
export async function closedPort(): Promise<number> {
  const code = await new Promise<string>((resolve) => {
    const socket = connect(REFUSED_PORT, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
  if (code !== 'ECONNREFUSED')
    throw new Error(
      `port ${String(REFUSED_PORT)} on 127.0.0.1 did not refuse a connection (${code}): a refused request cannot be played here`,
    );
  return REFUSED_PORT;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function headersOf(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name === FRAME_HEADER || value === undefined) continue;
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
}

/** Starts the server for one recording. `name` is the recording's, for the error a spent recording gives. */
export function piServer(recording: {
  readonly name: string;
  readonly frames: readonly PiFrame[];
}): PiReplay {
  const { name, frames } = recording;
  const taken = new Set<number>();
  const requests: PiRequest[] = [];
  const played: number[] = [];
  const sockets = new Set<Socket>();
  /** The responses whose finish waits for later requests. */
  const waiting: { wanted: number; end: () => void }[] = [];

  const play = (response: ServerResponse, frame: PiFrame | undefined): void => {
    if (frame === undefined || !('response' in frame)) {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: `${name}: no response frame`, code: 500 } }));
      return;
    }
    const { status, headers, body, complete } = frame.response;
    response.writeHead(status, {
      'content-type': status === 200 ? 'text/event-stream' : 'application/json',
      ...headers,
    });
    // A response the adapter cut stays open after its recorded bytes: the replayed adapter cuts it again.
    if (complete === false) {
      response.write(body);
      return;
    }
    const wanted = Math.min(frame.response.after ?? 0, frames.length);
    const finish = wanted > taken.size ? body.search(FINISH) : -1;
    if (finish < 0) {
      response.end(body);
      return;
    }
    // The finish waits for the requests that had been sent when the recorded response ended.
    response.write(body.slice(0, finish));
    waiting.push({ wanted, end: () => response.end(body.slice(finish)) });
  };

  const server: Server = createServer((request, response) => {
    void readBody(request).then((text) => {
      const index = Number(request.headers[FRAME_HEADER]);
      requests.push({
        method: request.method ?? '',
        path: request.url ?? '',
        headers: headersOf(request),
        body: parse(text),
      });
      play(response, frames[index]);
      return undefined;
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const listening = new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );
  let refused: Promise<number> | undefined;

  /** The next frame of the request's conversation, in recorded order. */
  const next = (body: unknown): number | undefined => {
    const conversation = conversationOf(body);
    const index = frames.findIndex(
      (frame, i) => !taken.has(i) && conversationOf(frame.request.body) === conversation,
    );
    if (index < 0) return undefined;
    taken.add(index);
    for (const held of waiting.splice(0)) {
      if (held.wanted > taken.size) waiting.push(held);
      else held.end();
    }
    return index;
  };

  const replayFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.clone().text();
    const index = next(parse(text));
    const url = new URL(request.url);
    const path = url.pathname.slice(url.pathname.lastIndexOf('/chat/'));
    if (index === undefined)
      throw new Error(`recording ${name} has no frame left for a request to ${path}`);
    played.push(index);
    const frame = frames[index]!;
    const port = 'throw' in frame ? await (refused ??= closedPort()) : await listening;
    const headers = new Headers(request.headers);
    headers.set(FRAME_HEADER, String(index));
    return fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method: request.method,
      headers,
      body: text,
      // The caller's signal, not this `Request`'s: a held response is cut by it long after `request` is dropped.
      ...withSignal(signalOf(input, init)),
    });
  };

  return {
    fetch: replayFetch,
    requests,
    played,
    unplayed: () => frames.length - taken.size,
    close: async () => {
      await listening;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
