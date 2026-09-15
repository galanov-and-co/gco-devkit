/**
 * JSON-RPC 2.0 over stdio, framed one JSON object per line — the `codex
 * app-server` wire protocol (decisions.md D12; runtime RFC §20's Codex row:
 * "The app-server (`codex app-server`, JSON-RPC over stdio), spawned by the
 * package, the only entry that takes `dynamicTools`"). One process per
 * `prompt()` call in this phase (phase-2-llm-backends.md step 2.2 note: "the
 * runtime may pool later").
 *
 * The app-server is peer-to-peer, not strictly client/server: the process we
 * spawn sends us **requests** too (`item/tool/call` for a `dynamicTools`
 * call, approval prompts, ...) that this transport must answer on the same
 * connection. `CodexTransport` therefore exposes both directions: `request`
 * to call the server, `onNotification`/`onRequest` to receive its
 * notifications and requests, and `respond`/`respondError` to answer one.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (error: JsonRpcErrorShape) => void;
}

/** One decoded stdout line: a notification, a server request, or a response to our own request — named fields so `handleLine` reads them without `noPropertyAccessFromIndexSignature` friction. */
interface ParsedLine {
  method?: string;
  id?: number | string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcErrorShape;
}

export interface CodexTransportOptions {
  /** The binary to spawn. Defaults to `codex` on `PATH` (decisions.md D12). */
  command?: string;
  /** Defaults to `['app-server']`. Overridable so a probe can add `--experimental` flags if ever needed. */
  args?: string[];
  env?: Record<string, string | undefined>;
}

/**
 * The public surface `backends/codex.ts` depends on — an interface rather
 * than the concrete class, so a unit test can hand `run()` a plain mock
 * object instead of a real spawned process.
 */
export interface CodexTransportLike {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  onNotification(method: string, handler: (params: unknown) => void): void;
  onRequest(method: string, handler: (params: unknown, id: number | string) => void): void;
  respond(id: number | string, result: unknown): void;
  respondError(id: number | string, error: JsonRpcErrorShape): void;
  close(): void;
}

/**
 * A minimal JSON-RPC 2.0 client/peer over one child process's stdio.
 * Deliberately narrow: only what `backends/codex.ts` needs — no
 * reconnection, no batching, no notification-only broadcast beyond a single
 * handler per method (the protocol this package speaks never needs more).
 */
export class CodexTransport implements CodexTransportLike {
  private readonly child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly notificationHandlers = new Map<string, (params: unknown) => void>();
  private readonly requestHandlers = new Map<
    string,
    (params: unknown, id: number | string) => void
  >();
  private closed = false;
  private closeError: Error | undefined;

  constructor(options: CodexTransportOptions = {}) {
    this.child = spawn(options.command ?? 'codex', options.args ?? ['app-server'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: options.env ?? process.env,
    });

    const rl = createInterface({ input: this.child.stdout });
    rl.on('line', (line) => this.handleLine(line));

    this.child.on('error', (error) => {
      this.closeError = error;
    });
    this.child.on('exit', () => {
      this.closed = true;
      const reason: JsonRpcErrorShape = {
        code: -32000,
        message: this.closeError?.message ?? 'codex app-server exited',
      };
      for (const [, call] of this.pending) {
        call.reject(reason);
      }
      this.pending.clear();
    });
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let message: ParsedLine;
    try {
      message = JSON.parse(line) as ParsedLine;
    } catch {
      // A non-JSON line on stdout is a protocol violation, not a value this
      // transport can act on; drop it rather than crash the turn.
      return;
    }

    if (message.method !== undefined && message.id === undefined) {
      // A notification: no reply expected.
      const handler = this.notificationHandlers.get(message.method);
      handler?.(message.params);
      return;
    }

    if (message.method !== undefined && message.id !== undefined) {
      // A request from the server (e.g. `item/tool/call`): the caller must
      // answer via `respond`/`respondError`.
      const handler = this.requestHandlers.get(message.method);
      const id = message.id;
      if (handler) {
        handler(message.params, id);
      } else {
        this.respondError(id, { code: -32601, message: `no handler for ${message.method}` });
      }
      return;
    }

    if (message.id !== undefined) {
      // A response to one of our own requests.
      const id = message.id as number;
      const call = this.pending.get(id);
      if (!call) return;
      this.pending.delete(id);
      if (message.error !== undefined) {
        call.reject(message.error);
      } else {
        call.resolve(message.result);
      }
    }
  }

  private writeLine(payload: unknown): void {
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  /** Call a method on the server and wait for its response. */
  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new Error(`codex app-server: connection closed, cannot call ${method}`),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.writeLine({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** Register the handler for one notification method (the server's fire-and-forget messages). At most one handler per method. */
  onNotification(method: string, handler: (params: unknown) => void): void {
    this.notificationHandlers.set(method, handler);
  }

  /** Register the handler for one request method the server sends us (e.g. `item/tool/call`). The handler must eventually call `respond` or `respondError` with the same id. */
  onRequest(method: string, handler: (params: unknown, id: number | string) => void): void {
    this.requestHandlers.set(method, handler);
  }

  /** Answer a server-initiated request with a result. */
  respond(id: number | string, result: unknown): void {
    this.writeLine({ jsonrpc: '2.0', id, result });
  }

  /** Answer a server-initiated request with an error. */
  respondError(id: number | string, error: JsonRpcErrorShape): void {
    this.writeLine({ jsonrpc: '2.0', id, error });
  }

  /** Terminate the spawned process. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
  }
}
