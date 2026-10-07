// The recording `fetch` for Pi (D3): it keeps each chat request with the response it got, or the connection failure
// it met, as the frames the replay server plays (tests/contract/replay/pi-server.ts). No `Authorization` header is
// kept, so no frame holds the key.
import { thrownEnd } from '../contract/record.js';
import type { PiFrame, PiRequest, PiResponse } from '../contract/replay/pi-server.js';
import { signalOf, withSignal } from '../fake/request-signal.js';

/** The key a replay passes as its own: its request log shows it on every request. */
export const RECORDED_KEY = 'recorded-key';

/** The request headers a recording keeps: what the endpoint reads, and nothing naming the machine. */
const KEPT_REQUEST = ['accept', 'content-type', 'x-session-id'];
/** The response headers a recording keeps. */
const KEPT_RESPONSE = ['content-type', 'retry-after'];

export const CHAT_PATH = '/chat/completions';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface PiRecorder {
  readonly fetch: typeof fetch;
  /** The chat requests since the last `reset()`, in the order they were sent. */
  frames(): PiFrame[];
  reset(): void;
  /** Registers the listener called at each response's first bytes, replacing any earlier one. */
  watchOutput(listener: () => void): void;
  /** Sends each chat request `when` picks, by its number since the last `reset()` (from 0), to `baseUrl` instead. */
  redirect(when: (n: number) => boolean, baseUrl: string): void;
}

function kept(headers: Headers, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = headers.get(name);
    if (value === null) continue;
    out[name] = value;
  }
  return out;
}

export interface ToolCall {
  readonly name: string;
  /** The arguments' JSON text, its streamed pieces joined. */
  readonly arguments: string;
}

/**
 * The tool calls a recorded SSE response made: each call's name and arguments, joined over its chunks. In a response
 * that is not `whole`, still arriving or cut, the text after the last newline is a line not yet received and is
 * left out; every line that ended must be JSON, and in a whole response every line.
 */
export function toolCallsOf(body: string, whole: boolean): ToolCall[] {
  const calls: { name: string; arguments: string }[] = [];
  const lines = body.split('\n');
  if (!whole) lines.pop();
  for (const line of lines) {
    if (!line.startsWith('data: {')) continue;
    const chunk = JSON.parse(line.slice('data: '.length)) as {
      choices?: {
        delta?: {
          tool_calls?: { index?: number; function?: { name?: string; arguments?: string } }[];
        };
      }[];
    };
    for (const delta of chunk.choices?.[0]?.delta?.tool_calls ?? []) {
      const call = (calls[delta.index ?? 0] ??= { name: '', arguments: '' });
      call.name += delta.function?.name ?? '';
      call.arguments += delta.function?.arguments ?? '';
    }
  }
  return calls.filter(Boolean);
}

/** Every tool call the recorded responses made, in order. */
export const toolCalls = (frames: readonly PiFrame[]): ToolCall[] =>
  frames.flatMap((frame) =>
    'response' in frame ? toolCallsOf(frame.response.body, frame.response.complete !== false) : [],
  );

/** A recorder on `inner`, the `fetch` its requests go out through. */
export function piRecorderOn(inner: typeof fetch): PiRecorder {
  let frames: (PiFrame | { request: PiRequest })[] = [];
  let listener: () => void = () => undefined;
  let redirect: { when: (n: number) => boolean; baseUrl: string } | undefined;
  let sent = 0;

  const recording: typeof fetch = async (input, init) => {
    let request = new Request(input, init);
    const url = new URL(request.url);
    const signal = withSignal(signalOf(input, init));
    if (!url.pathname.endsWith(CHAT_PATH)) return inner(request, signal);
    const n = sent++;
    if (redirect?.when(n) === true) {
      request = new Request(`${redirect.baseUrl}${CHAT_PATH}`, request);
    }
    const text = await request.clone().text();
    const entry: { request: PiRequest; response?: PiResponse; throw?: PiFrameThrow } = {
      request: {
        method: request.method,
        path: CHAT_PATH,
        headers: kept(request.headers, KEPT_REQUEST),
        body: JSON.parse(text) as unknown,
      },
    };
    const mine = frames;
    mine.push(entry);
    let response: Response;
    try {
      response = await inner(request, signal);
    } catch (error) {
      const end = thrownEnd(error);
      if (end.end === 'throw') entry.throw = { message: end.message, code: end.code ?? '' };
      throw error;
    }
    const recorded: Mutable<PiResponse> = {
      status: response.status,
      headers: kept(response.headers, KEPT_RESPONSE),
      body: '',
      complete: false,
    };
    entry.response = recorded;
    if (response.body === null) {
      recorded.complete = true;
      return response;
    }
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    const sse = (response.headers.get('content-type') ?? '').includes('text/event-stream');
    let first = true;
    let over = false;
    /**
     * The response is over: read to its end, or cut by its reader. A stream is whole once its last event arrived,
     * whoever stopped reading after it; anything else is whole only when read to its end.
     */
    const finish = (readToEnd: boolean): void => {
      if (over) return;
      over = true;
      recorded.body += decoder.decode();
      if (!(sse ? recorded.body.includes('data: [DONE]') : readToEnd)) return;
      recorded.complete = true;
      // Later requests were already out when this response ended: a replay keeps that order.
      if (sent > n + 1) recorded.after = sent;
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          finish(true);
          controller.close();
          return;
        }
        if (!over) recorded.body += decoder.decode(value, { stream: true });
        if (first) {
          first = false;
          listener();
        }
        controller.enqueue(value);
      },
      cancel: (reason) => {
        finish(false);
        return reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  return {
    fetch: recording,
    frames: () =>
      frames.flatMap((frame): PiFrame[] => {
        if ('throw' in frame) return [frame];
        if (!('response' in frame)) return [];
        const { complete, ...response } = frame.response;
        return [
          { request: frame.request, response: complete === false ? frame.response : response },
        ];
      }),
    reset: () => {
      frames = [];
      sent = 0;
    },
    watchOutput: (next) => void (listener = next),
    redirect: (when, baseUrl) => void (redirect = { when, baseUrl }),
  };
}

type PiFrameThrow = Extract<PiFrame, { throw: unknown }>['throw'];
