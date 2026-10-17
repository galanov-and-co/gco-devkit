// Pi against the mock server (test-only): frames for the replay server (tests/contract/replay/pi-server.ts), an
// agent on the real adapter over it, and a session straight on the adapter.
import { Harness } from '@earendil-works/pi-durable';

import {
  createAgentFrom,
  type Agent,
  type AgentConfig,
  type AgentInternals,
} from '../../../agent/src/agent.js';
import type {
  HarnessEvent,
  HarnessSession,
  Registry,
  RoutingTable,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import type { LogEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { filterTable } from '../../../agent/src/routing.js';
import type {
  PiFrame,
  PiRequest,
  PiResponse,
} from '../../../agent/tests/contract/replay/pi-server.js';
import { createPiHarness, type OpenHarness, type PiDeps } from '../../src/adapter.server.js';

/** A frame that holds a response, not a refused connection. */
export interface Answered {
  readonly request: PiRequest;
  readonly response: PiResponse;
}

export const KEY = 'the-passed-key';
export const MODEL = 'openai/gpt-5-nano';
export const PI = { harness: 'pi', id: MODEL } as const;

export const openPi: OpenHarness = (storage, options, context) =>
  Harness.open(storage, options, context);

const requestOf = (user: string): PiFrame['request'] => ({
  method: 'POST',
  path: '/chat/completions',
  headers: {},
  body: { messages: [{ role: 'user', content: user }] },
});

/** A frame answering the conversation that began with `user` with an error status. */
export const refusing = (user: string, status = 500): Answered => ({
  request: requestOf(user),
  response: {
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ error: { code: status, message: 'the mock server refuses' } }),
  },
});

/** A frame that leaves the conversation's request open, answering nothing: a request in flight. */
export const hanging = (user: string): Answered => ({
  request: requestOf(user),
  response: { status: 200, body: '', complete: false },
});

const chunk = (delta: object, finish: string | null, usage?: object): string =>
  `data: ${JSON.stringify({
    id: 'gen-mock',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage === undefined ? {} : { usage }),
  })}\n\n`;
export const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
const DONE = 'data: [DONE]\n\n';

/** A frame answering the conversation that began with `user` with `text`, as a whole stream. */
export const answering = (user: string, text: string, usage: object = USAGE): Answered => ({
  request: requestOf(user),
  response: {
    status: 200,
    body: chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop', usage) + DONE,
  },
});

/** A frame answering with one call of the tool `name`, as a whole stream. */
export const calling = (user: string, name: string, args: object): Answered => ({
  request: requestOf(user),
  response: {
    status: 200,
    body:
      chunk(
        {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_mock_1',
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        null,
      ) +
      chunk({}, 'tool_calls', USAGE) +
      DONE,
  },
});

/** A frame that streams `text` and then stays open: a response cut mid-stream. */
export const streaming = (user: string, text: string): Answered => ({
  request: requestOf(user),
  response: {
    status: 200,
    body: chunk({ role: 'assistant', content: text }, null),
    complete: false,
  },
});

/** A recorded frame, re-addressed to the conversation that begins with `user`. */
export const readdressed = (frame: PiFrame, user: string): PiFrame => ({
  ...frame,
  request: requestOf(user),
});

export interface MockBody {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
  readonly response_format?: unknown;
  readonly reasoning?: unknown;
}

/** A chat body's user messages, each as its text. */
export const usersOf = (body: unknown): string[] =>
  (body as MockBody).messages
    .filter((message) => message.role === 'user')
    .map((message) =>
      typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
    );

export const table: RoutingTable = {
  mock: { kind: 'text', cells: [{ harness: 'pi', model: MODEL, effort: 'low', priority: 0 }] },
};

export interface MockAgent {
  readonly agent: Agent;
  readonly logged: LogEvent[];
}

/** An agent on Pi alone over `deps`, with the key passed in code and no wait between retries. */
export function mockAgent(
  deps: PiDeps,
  config: Partial<AgentConfig> = {},
  internals: Partial<AgentInternals> = {},
): MockAgent {
  const logged: LogEvent[] = [];
  const registry: Registry = {
    build: 'server',
    harnesses: [pi],
    providers: [fal],
    adapters: { pi: createPiHarness(deps) },
    table,
    routes: filterTable(table, [pi], 'server'),
  };
  const agent = createAgentFrom(
    registry,
    {
      harnesses: { pi: { auth: { provider: 'fal', apiKey: KEY } } },
      ...config,
      eventLog: [onEvent((event) => logged.push(event)), ...(config.eventLog ?? [])],
    },
    { ...serverInternals(), retryDelaysMs: [0, 0, 0], ...internals },
  );
  return { agent, logged };
}

export const specOf = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  model: MODEL,
  access: { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint: fal.text },
  tooling: 'none',
  builtin: null,
  tools: { specs: [], call: () => Promise.resolve({ ok: true, text: 'ok' }) },
  workspace: false,
  mcp: {},
  keepTranscript: false,
  ...over,
});

export interface Reading {
  readonly session: HarnessSession;
  readonly events: HarnessEvent[];
  /** Resolves once the session's events have ended. */
  readonly ended: Promise<void>;
  /** Resolves at the first event of `type`. */
  next(type: HarnessEvent['type']): Promise<HarnessEvent>;
  /** Resolves once `count` turns have ended, each with a `turnEnd` or the session's error. */
  turns(count: number): Promise<void>;
}

/** Reads a session's events into an array as they come. */
export function reading(session: HarnessSession): Reading {
  const events: HarnessEvent[] = [];
  const waiting: { type: string; resolve: (event: HarnessEvent) => void }[] = [];
  const counting: { count: number; resolve: () => void }[] = [];
  const over = (): number =>
    events.filter((event) => event.type === 'turnEnd' || event.type === 'error').length;
  const ended = (async () => {
    for await (const event of session.events) {
      events.push(event);
      for (const counter of counting.splice(0)) {
        if (over() >= counter.count) counter.resolve();
        else counting.push(counter);
      }
      for (const waiter of waiting.splice(0)) {
        if (waiter.type === event.type) waiter.resolve(event);
        else waiting.push(waiter);
      }
    }
  })();
  return {
    session,
    events,
    ended,
    next: (type) => {
      const seen = events.find((event) => event.type === type);
      if (seen !== undefined) return Promise.resolve(seen);
      return new Promise((resolve) => waiting.push({ type, resolve }));
    },
    turns: (count) =>
      over() >= count
        ? Promise.resolve()
        : new Promise((resolve) => counting.push({ count, resolve })),
  };
}
