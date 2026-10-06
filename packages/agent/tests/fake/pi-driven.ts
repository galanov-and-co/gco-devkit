// The real `pi-durable`, `pi-ai` and OpenAI SDK driven through three turns over a scripted `fetch` (test-only): two
// long inputs, so a compaction has something to cut, then a short third. Every request the adapter lets out is
// recorded with its headers and body; nothing leaves the process.
import { answering, openPi, reading, specOf, usersOf, USAGE, type MockBody } from './pi-mock.js';
import type { HarnessEvent, SessionSpec } from '../../src/contracts.js';
import { createPiHarness } from '../../src/harnesses/pi/adapter.server.js';

/** A model Pi's catalog lacks: Pi's default window of 128,000 tokens, 16,384 of them reserved. */
export const UNLISTED = 'mock/unlisted-model';

export interface DrivenRequest {
  /** `answer`: a generation request; `overflow`: the one answered 400; `summary`: a compaction's summary call. */
  readonly kind: 'answer' | 'overflow' | 'summary';
  /** The URL the request was sent to. */
  readonly url: string;
  /** The headers as the passed `fetch` received them; the conversation's own session id reads `<own>`. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: MockBody & Readonly<Record<string, unknown>>;
}

export interface Driven {
  readonly requests: readonly DrivenRequest[];
  readonly events: readonly HarnessEvent[];
  readonly turnEnds: readonly Extract<HarnessEvent, { type: 'turnEnd' }>[];
  /** The kinds of the requests sent by the third turn's end, before `close()`. */
  readonly sentAtThirdEnd: readonly string[];
  /** How many requests were unanswered when the third turn ended. */
  readonly inFlightAtThirdEnd: number;
}

export interface Drive {
  readonly spec?: Partial<SessionSpec>;
  /** The prompt tokens the second turn's answer reports: what Pi measures the third turn's context from. */
  readonly secondPromptTokens?: number;
  /** Answer the third turn's first request with a context-overflow 400. */
  readonly overflow?: boolean;
  /** Called with the conversation's own session id, as the first request carries it, before that request is answered. */
  readonly onSessionId?: (id: string) => void;
}

const sse = (text: string, usage: object = USAGE): Response =>
  new Response(answering('x', text, usage).response.body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

export async function drive(options: Drive = {}): Promise<Driven> {
  const requests: DrivenRequest[] = [];
  let inFlight = 0;
  let own: string | undefined;
  const fetchImpl: typeof fetch = async (input, init) => {
    inFlight += 1;
    try {
      const body = (await new Request(input, init).json()) as DrivenRequest['body'];
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const users = usersOf(body);
      const summary = users.some((user) => user.includes('<conversation>'));
      // The first request is a generation's: its session id is the conversation's own.
      if (!summary && own === undefined && headers['x-session-id'] !== undefined) {
        own = headers['x-session-id'];
        options.onSessionId?.(own);
      }
      const url = new Request(input).url;
      if (headers['x-session-id'] !== undefined && headers['x-session-id'] === own)
        headers['x-session-id'] = '<own>';
      // A turn of the loop, so a request is seen in flight by whatever the adapter does meanwhile.
      await new Promise((resolve) => setImmediate(resolve));
      if (summary) {
        requests.push({ kind: 'summary', url, headers, body });
        return sse('SUMMARY');
      }
      const overflowed = requests.some((request) => request.kind === 'overflow');
      if (options.overflow === true && users.at(-1) === 'third' && !overflowed) {
        requests.push({ kind: 'overflow', url, headers, body });
        const message = 'This endpoint’s maximum context length is 128000 tokens.';
        return new Response(JSON.stringify({ error: { code: 400, message } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      requests.push({ kind: 'answer', url, headers, body });
      const second = users.at(-1)?.startsWith('beta') === true;
      const prompt = second ? options.secondPromptTokens : undefined;
      return sse(
        `ANSWER-${String(requests.length)}`,
        prompt === undefined
          ? USAGE
          : { ...USAGE, prompt_tokens: prompt, total_tokens: prompt + 5 },
      );
    } finally {
      inFlight -= 1;
    }
  };
  const harness = createPiHarness({ open: openPi, fetch: fetchImpl })({ runId: 'r1' });
  const read = reading(
    harness.start(specOf({ model: UNLISTED, ...options.spec }), 'alpha '.repeat(24_000)),
  );
  await read.turns(1);
  read.session.turn('beta '.repeat(24_000));
  await read.turns(2);
  read.session.turn('third');
  await read.turns(3);
  const sentAtThirdEnd = requests.map((request) => request.kind);
  const inFlightAtThirdEnd = inFlight;
  await read.session.close();
  await harness.end?.();
  return {
    requests,
    events: read.events,
    turnEnds: read.events.filter(
      (event): event is Extract<HarnessEvent, { type: 'turnEnd' }> => event.type === 'turnEnd',
    ),
    sentAtThirdEnd,
    inFlightAtThirdEnd,
  };
}
