// A scripted `fetch` for Pi's chat requests (test-only): each request is kept with its headers and parsed body, and
// answered by the next answer of the script, the last one repeating. An answer is a whole SSE stream, one cut after
// its chunks, an error status, a connection failure, or no answer at all until the request's signal ends it.
import { MODEL } from './pi-mock.js';

export interface ChatCall {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown> & {
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  };
}

export type ChatAnswer =
  | { readonly kind: 'stream'; readonly chunks: readonly object[] }
  /** The chunks, then the body fails as Node's `fetch` fails a cut connection: `TypeError: terminated`. */
  | { readonly kind: 'cut'; readonly chunks: readonly object[] }
  | { readonly kind: 'status'; readonly status: number }
  | { readonly kind: 'throw'; readonly error: Error }
  /** No reply until the request's signal ends it. */
  | { readonly kind: 'hang' };

export const chunk = (delta: object, finish: string | null, usage?: object): object => ({
  id: 'gen-mock',
  object: 'chat.completion.chunk',
  created: 1,
  model: MODEL,
  choices: [{ index: 0, delta, finish_reason: finish }],
  ...(usage === undefined ? {} : { usage }),
});

/** A whole answer of `text`, its final chunk carrying `usage`. */
export const answer = (text: string, usage: object): ChatAnswer => ({
  kind: 'stream',
  chunks: [chunk({ role: 'assistant', content: text }, null), chunk({}, 'stop', usage)],
});

/** `text` streamed, then the connection cut before any usage. */
export const cutAfter = (text: string): ChatAnswer => ({
  kind: 'cut',
  chunks: [chunk({ role: 'assistant', content: text }, null)],
});

const encoder = new TextEncoder();
const frames = (chunks: readonly object[]): string =>
  chunks.map((each) => `data: ${JSON.stringify(each)}\n\n`).join('');

function respond(answer: ChatAnswer, signal: AbortSignal | undefined): Promise<Response> {
  switch (answer.kind) {
    case 'stream':
      return Promise.resolve(
        new Response(`${frames(answer.chunks)}data: [DONE]\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    case 'cut': {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(frames(answer.chunks)));
          setTimeout(() => controller.error(new TypeError('terminated')), 5);
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      );
    }
    case 'status':
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: answer.status, message: 'refused' } }), {
          status: answer.status,
          headers: { 'content-type': 'application/json' },
        }),
      );
    case 'throw':
      return Promise.reject(answer.error);
    case 'hang':
      return new Promise((_resolve, reject) => {
        if (signal?.aborted) reject(signal.reason as Error);
        signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      });
  }
}

export interface ChatFetch {
  readonly fetch: typeof fetch;
  readonly calls: ChatCall[];
}

export function chatFetch(...script: ChatAnswer[]): ChatFetch {
  const calls: ChatCall[] = [];
  return {
    calls,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const text = await request.text();
      calls.push({
        url: request.url,
        headers: Object.fromEntries(new Headers(init?.headers ?? request.headers).entries()),
        body: JSON.parse(text) as ChatCall['body'],
      });
      const next = script[Math.min(calls.length - 1, script.length - 1)];
      if (next === undefined) throw new Error('the script has no answer');
      return respond(next, init?.signal ?? undefined);
    },
  };
}

/** The image parts of a chat body's user messages, in order. */
export const imagesOf = (call: ChatCall): unknown[] =>
  call.body.messages
    .filter((message) => message.role === 'user' && Array.isArray(message.content))
    .flatMap((message) => message.content as { type: string }[])
    .filter((part) => part.type === 'image_url');
