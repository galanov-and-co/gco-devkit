// A scripted Codex app-server for the adapter's unit tests (phase-4-codex.md steps 6–12): a `CodexTransport` double
// that answers each request from a per-method script, holds an answer until the test releases it, sends the
// adapter notifications and server requests, and exits on `kill()`, on demand, or (by default) when its stdin ends.
// Every frame the adapter sends is kept in `sent`, in order.
import { readFileSync } from 'node:fs';

import {
  RpcFailure,
  type CodexTransport,
  type Exit,
  type Frame,
  type TransportFactory,
  type TransportOptions,
} from '../../src/harnesses/codex/transport.js';

export const THREAD = '019a0000-0000-7000-8000-00000000aaaa';
export const TURN = '019a0000-0000-7000-8000-00000000bbbb';
export const ROLLOUT = `/codex-home/sessions/2026/10/05/rollout-2026-10-05T00-00-00-${THREAD}.jsonl`;

export const MODEL_LIST = JSON.parse(
  readFileSync(new URL('../fixtures/probe/codex-model-list.json', import.meta.url), 'utf8'),
) as { data: { model: string; id: string; hidden: boolean }[]; nextCursor: string | null };

/** One method's answer: a value, a function of the params or an `RpcFailure` to answer with an error. */
export type Answer = unknown;
export type Script = Readonly<Record<string, Answer>>;

export const thread = (id = THREAD, path: string | null = ROLLOUT): unknown => ({
  thread: { id, path, ephemeral: false },
});
export const turn = (id = TURN): unknown => ({ turn: { id, status: 'inProgress', items: [] } });

/** The answers of a session that passes the guard and the model check and starts a thread. */
export const HAPPY: Script = {
  initialize: { userAgent: 'fake' },
  'account/read': {
    account: { type: 'chatgpt', email: 'x@example.invalid', planType: 'pro' },
    requiresOpenaiAuth: true,
  },
  'model/list': MODEL_LIST,
  'config/read': { config: {} },
  'thread/start': thread(),
  'thread/resume': (params: unknown) => thread((params as { threadId: string }).threadId),
  'turn/start': turn(),
  'turn/steer': (params: unknown) => ({
    turnId: (params as { expectedTurnId: string }).expectedTurnId,
  }),
  'turn/interrupt': {},
  'thread/backgroundTerminals/clean': {},
  'account/rateLimits/read': { rateLimits: { primary: null, secondary: null } },
};

export interface SentFrame {
  readonly method: string;
  readonly params: unknown;
  readonly kind: 'request' | 'notification';
}

interface Held {
  readonly method: string;
  readonly release: () => void;
}

export class FakeCodexServer implements CodexTransport {
  readonly pid: number;
  readonly options: TransportOptions;
  readonly sent: SentFrame[] = [];
  readonly frames: Frame[] = [];
  /** What the server answered the adapter's server requests, in order. */
  readonly answers: { method: string; answer?: unknown; failure?: RpcFailure }[] = [];
  stdinEnded = false;
  killed = false;
  /** Exit when stdin ends, as the app-server does (D20). */
  exitOnEof = true;
  private script: Record<string, Answer>;
  private readonly holds = new Set<string>();
  private readonly held: Held[] = [];
  private readonly notes: ((method: string, params: unknown) => void)[] = [];
  private readonly exits: ((exit: Exit) => void)[] = [];
  private readonly frameListeners: ((frame: Frame) => void)[] = [];
  private readonly pending = new Set<(error: Error) => void>();
  private requestHandler: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  private ended: Exit | undefined;

  constructor(pid: number, options: TransportOptions, script: Script) {
    this.pid = pid;
    this.options = options;
    this.script = { ...script };
  }

  get exited(): boolean {
    return this.ended !== undefined;
  }

  /** The methods of every frame sent, requests and notifications. */
  methods(): string[] {
    return this.sent.map((frame) => frame.method);
  }

  /** The params of every request of `method`. */
  paramsOf(method: string): Record<string, unknown>[] {
    return this.sent
      .filter((frame) => frame.method === method)
      .map((frame) => frame.params as Record<string, unknown>);
  }

  /** Answers `method` with this from now on. */
  answer(method: string, answer: Answer): void {
    this.script[method] = answer;
  }

  /** Holds every answer to `method` until `release(method)`. */
  hold(method: string): void {
    this.holds.add(method);
  }

  /** Releases the held answers to `method`, and answers it at once from now on. */
  release(method: string): void {
    this.holds.delete(method);
    for (const held of this.held.filter((h) => h.method === method)) {
      this.held.splice(this.held.indexOf(held), 1);
      held.release();
    }
  }

  /** Whether an answer to `method` is held. */
  holding(method: string): boolean {
    return this.held.some((h) => h.method === method);
  }

  request(method: string, params: unknown): Promise<unknown> {
    this.record({ method, params, kind: 'request' });
    const id = this.sent.length;
    if (this.ended) return Promise.reject(new Error('the Codex app-server exited (fake)'));
    return new Promise((resolve, reject) => {
      const fail = (error: Error): void => reject(error);
      this.pending.add(fail);
      const settle = (): void => {
        this.pending.delete(fail);
        if (this.ended) return;
        const entry = this.script[method];
        if (entry === undefined) {
          reject(new RpcFailure(-32601, `fake: no answer for ${method}`));
          return;
        }
        let value: unknown;
        try {
          value = typeof entry === 'function' ? (entry as (p: unknown) => Answer)(params) : entry;
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        // A hung request stays pending: the process's exit rejects it, as the real transport does.
        if (value === HANG) {
          this.pending.add(fail);
          return;
        }
        // The answer on the wire, as the real transport reports it to a frame listener.
        const answer =
          value instanceof RpcFailure
            ? { id, error: { code: value.code, message: value.message } }
            : { id, result: value };
        for (const listener of this.frameListeners)
          listener({ direction: 'received', message: answer });
        if (value instanceof RpcFailure) reject(value);
        else resolve(value);
      };
      if (this.holds.has(method)) this.held.push({ method, release: settle });
      else queueMicrotask(settle);
    });
  }

  notify(method: string, params?: unknown): void {
    this.record({ method, params, kind: 'notification' });
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notes.push(handler);
  }

  onRequest(handler: (method: string, params: unknown) => Promise<unknown>): void {
    this.requestHandler = handler;
  }

  onExit(handler: (exit: Exit) => void): void {
    this.exits.push(handler);
  }

  onFrame(listener: (frame: Frame) => void): void {
    this.frameListeners.push(listener);
  }

  endInput(): void {
    this.stdinEnded = true;
    if (this.exitOnEof) queueMicrotask(() => this.exit(0, null));
  }

  kill(): void {
    if (this.ended) return;
    this.killed = true;
    queueMicrotask(() => this.exit(null, 'SIGKILL'));
  }

  /** The server sends a notification. */
  emit(method: string, params: unknown): void {
    if (this.ended) return;
    const message = { method, params };
    for (const listener of this.frameListeners) listener({ direction: 'received', message });
    for (const handler of this.notes) handler(method, params);
  }

  /** The server sends a request; resolves with the adapter's answer, or its failure as `{ failure }`. */
  async ask(method: string, params: unknown): Promise<unknown> {
    const handler = this.requestHandler;
    if (handler === undefined) throw new Error('fake: no request handler');
    try {
      const answer = await handler(method, params);
      this.answers.push({ method, answer });
      return answer;
    } catch (error) {
      const failure = error as RpcFailure;
      this.answers.push({ method, failure });
      return { failure };
    }
  }

  /** The process exits; with `error`, it never started. */
  exit(code: number | null, signal: string | null, error?: string): void {
    if (this.ended) return;
    this.ended = error === undefined ? { code, signal } : { code, signal, error };
    const failure = new Error(
      error === undefined
        ? `the Codex app-server exited (${signal === null ? `code ${String(code)}` : `signal ${signal}`})`
        : `the Codex app-server did not start: ${error}`,
    );
    for (const fail of this.pending) fail(failure);
    this.pending.clear();
    for (const handler of this.exits) handler(this.ended);
  }

  private record(frame: SentFrame): void {
    this.sent.push(frame);
    const message =
      frame.kind === 'request'
        ? { id: this.sent.length, method: frame.method, params: frame.params }
        : { method: frame.method, params: frame.params };
    for (const listener of this.frameListeners) listener({ direction: 'sent', message });
  }
}

/** A script entry that never answers. */
export const HANG = Symbol('hang');

/** A transport factory handing out one scripted server per session; `servers` lists them in spawn order. */
export function fakeCodex(script: Script = HAPPY): TransportFactory & {
  servers: FakeCodexServer[];
  /** Applied to each server as it is made, before the adapter uses it. */
  setup?: (server: FakeCodexServer, index: number) => void;
} {
  const servers: FakeCodexServer[] = [];
  const factory = ((options: TransportOptions) => {
    const server = new FakeCodexServer(5000 + servers.length, options, script);
    factory.setup?.(server, servers.length);
    servers.push(server);
    return server;
  }) as unknown as TransportFactory & {
    servers: FakeCodexServer[];
    setup?: (server: FakeCodexServer, index: number) => void;
  };
  factory.servers = servers;
  return factory;
}

/** Lets every queued microtask and immediate run. */
export const flush = async (times = 3): Promise<void> => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
};
