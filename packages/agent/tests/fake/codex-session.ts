// One Codex adapter session over the scripted app-server, for the adapter's unit tests: the harness, its session,
// every event it emitted in order, and the server(s) it spawned.
import {
  fakeCodex,
  HAPPY,
  THREAD,
  TURN,
  type FakeCodexServer,
  type Script,
} from './codex-server.js';
import type {
  Harness,
  HarnessEvent,
  HarnessInput,
  HarnessSession,
  SessionSpec,
} from '../../src/contracts.js';
import { createCodexHarness } from '../../src/harnesses/codex/adapter.js';

export function codexSpec(over: Partial<SessionSpec> = {}): SessionSpec {
  return {
    model: 'gpt-5.6-luna',
    effort: 'low',
    access: { kind: 'subscription' },
    tooling: 'none',
    builtin: null,
    tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
    workspace: false,
    mcp: {},
    keepTranscript: true,
    ...over,
  };
}

export interface Started {
  readonly harness: Harness;
  readonly session: HarnessSession;
  /** Every event the session emitted, in order. */
  readonly events: HarnessEvent[];
  /** Whether the session's event stream has ended. */
  readonly done: () => boolean;
  /** The server of the n-th session started on this harness (the first by default). */
  readonly server: (n?: number) => FakeCodexServer;
  /** Starts another session on the same harness, as the core's retry does. */
  readonly again: (spec: SessionSpec, input: HarnessInput) => Omit<Started, 'again' | 'harness'>;
}

function read(session: HarnessSession): { events: HarnessEvent[]; done: () => boolean } {
  const events: HarnessEvent[] = [];
  let ended = false;
  void (async () => {
    for await (const event of session.events) events.push(event);
    ended = true;
  })();
  return { events, done: () => ended };
}

export interface StartOptions {
  readonly script?: Script;
  /** Runs on each server before the adapter uses it. */
  readonly setup?: (server: FakeCodexServer, index: number) => void;
}

/** Starts a session on the scripted app-server. */
export function startCodex(
  spec: SessionSpec = codexSpec(),
  input: HarnessInput = 'hi',
  { script = HAPPY, setup }: StartOptions = {},
): Started {
  const factory = fakeCodex(script);
  if (setup) factory.setup = setup;
  const harness = createCodexHarness({ transport: factory })({ runId: 'r' });
  const begin = (s: SessionSpec, i: HarnessInput) => {
    const index = factory.servers.length;
    const session = harness.start(s, i);
    return {
      session,
      ...read(session),
      server: (n = index) => factory.servers[n]!,
    };
  };
  const first = begin(spec, input);
  return { harness, ...first, server: (n = 0) => factory.servers[n]!, again: begin };
}

/** A notification on the session's thread. */
export const onThread = (params: Record<string, unknown> = {}): Record<string, unknown> => ({
  threadId: THREAD,
  turnId: TURN,
  ...params,
});

/** `turn/completed` on the session's thread with this status. */
export function completed(
  status: 'completed' | 'interrupted' | 'failed',
  error: unknown = null,
  id = TURN,
): Record<string, unknown> {
  return { threadId: THREAD, turn: { id, status, items: [], error } };
}
