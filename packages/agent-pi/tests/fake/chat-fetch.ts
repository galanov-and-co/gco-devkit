// A scripted `fetch` for Pi's chat requests (test-only): each request is kept with its headers and parsed body, and
// answered by the next answer of the script, the last one repeating, or held until the test answers it. An answer is
// a whole SSE stream, its chunks possibly spaced in time, one cut after its chunks, an error status, a connection
// failure, or no answer at all until the request's signal ends it.
import { MODEL } from './pi-mock.js';

export interface ChatCall {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown> & {
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  };
}

export type ChatAnswer =
  /** `gapMs` spaces the chunks, so Pi commits the message's partial text between them. */
  | { readonly kind: 'stream'; readonly chunks: readonly object[]; readonly gapMs?: number }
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

/** One call of the tool `name` with `args`, its final chunk carrying `usage`. */
export const toolCall = (name: string, args: object, usage: object) => ({
  kind: 'stream' as const,
  chunks: [
    chunk(
      {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: `call_${name}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      null,
    ),
    chunk({}, 'tool_calls', usage),
  ],
});

/** A stream that says `text` before the chunks of `answered`. */
export const saying = (
  text: string,
  answered: { readonly chunks: readonly object[] },
): ChatAnswer => ({
  kind: 'stream',
  chunks: [chunk({ role: 'assistant', content: text }, null), ...answered.chunks],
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
    case 'stream': {
      const { chunks, gapMs = 0 } = answer;
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (const [index, each] of chunks.entries()) {
            if (index > 0 && gapMs > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
            controller.enqueue(encoder.encode(frames([each])));
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      );
    }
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

/** A request held until the test answers it. */
export interface Held {
  readonly call: ChatCall;
  reply(answer: ChatAnswer): void;
}

export interface HeldFetch extends ChatFetch {
  /** The next request, in the order they were sent. */
  next(): Promise<Held>;
}

/** A `fetch` that holds every request until the test answers it; one whose signal ends first fails as aborted. */
export function heldFetch(): HeldFetch {
  const calls: ChatCall[] = [];
  const queue: Held[] = [];
  const waiting: ((held: Held) => void)[] = [];
  return {
    calls,
    next: () => {
      const held = queue.shift();
      return held === undefined
        ? new Promise((resolve) => waiting.push(resolve))
        : Promise.resolve(held);
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const call: ChatCall = {
        url: request.url,
        headers: Object.fromEntries(new Headers(init?.headers ?? request.headers).entries()),
        body: JSON.parse(await request.text()) as ChatCall['body'],
      };
      calls.push(call);
      const signal = init?.signal ?? undefined;
      const answer = await new Promise<ChatAnswer>((resolve, reject) => {
        const held: Held = { call, reply: resolve };
        signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
        const waiter = waiting.shift();
        if (waiter === undefined) queue.push(held);
        else waiter(held);
      });
      return respond(answer, signal);
    },
  };
}

/** The image parts of a chat body's user messages, in order. */
export const imagesOf = (call: ChatCall): unknown[] =>
  call.body.messages
    .filter((message) => message.role === 'user' && Array.isArray(message.content))
    .flatMap((message) => message.content as { type: string }[])
    .filter((part) => part.type === 'image_url');
