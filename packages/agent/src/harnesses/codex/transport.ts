// JSON-RPC over the stdio of one `codex app-server` process, one per session (D20), framed one JSON object per line
// with no `jsonrpc` member, as the app-server writes it. The process gets D15's allowlisted environment plus
// `CODEX_HOME`, a session's `childEnv` entry for it winning (D29), `-c forced_login_method="chatgpt"` (D15) and
// the fixed `features.*=false` pairs (D29). A spawn `error` and an exit each reject every pending call and fire the
// exit handlers, once, whichever comes first (the defect gco-devkit#481 found in `llm`).
import {
  spawn as nodeSpawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithStdioTuple,
  type StdioPipe,
} from 'node:child_process';
import { createInterface } from 'node:readline';

import { codexBinary } from './binary.js';
import { codex } from './harness.js';
import { childEnv, pick } from '../child-env.js';

/**
 * The app-server's arguments: the login is the CLI's ChatGPT one, never an API key (D15), and two features are off
 * for the whole process (D29). With plugins on, every app-server starts a curated-plugin sync before any thread
 * exists: a `git ls-remote` and clone of the vendor's plugin repository into `CODEX_HOME/.tmp` that outlive the
 * process, and a remote plugin catalog fetch. The shell snapshot runs a `zsh -lc` that sources the user's `.zshrc`
 * and can outlive the process; a thread's own `features` table replaces this one, so `config.ts` turns it off there
 * too. A `-c` value outranks `config.toml`, so no home turns either back on.
 */
export const CODEX_ARGS = [
  'app-server',
  '-c',
  'forced_login_method="chatgpt"',
  '-c',
  'features.plugins=false',
  '-c',
  'features.shell_snapshot=false',
] as const;

/** An error answer to a request, or what a server-request handler rejects with to send one. */
export class RpcFailure extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'RpcFailure';
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

/** How the process ended: its code or signal, or the spawn error's message. */
export interface Exit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly error?: string;
}

/** One line on the wire, parsed. */
export interface Frame {
  readonly direction: 'sent' | 'received';
  readonly message: unknown;
}

/** One app-server connection, as the adapter uses it; a double implements it in tests and the replay tier. */
export interface CodexTransport {
  /** The spawned process's pid. */
  readonly pid: number | undefined;
  /** True once the process exited or failed to spawn. */
  readonly exited: boolean;
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  onNotification(handler: (method: string, params: unknown) => void): void;
  /** The one handler for the server's requests: its value is the answer, an `RpcFailure` an error answer. */
  onRequest(handler: (method: string, params: unknown) => Promise<unknown>): void;
  onExit(handler: (exit: Exit) => void): void;
  onFrame(listener: (frame: Frame) => void): void;
  /** Ends the process's stdin, which starts its EOF cleanup (D20). */
  endInput(): void;
  /** SIGKILL. */
  kill(): void;
}

export interface TransportOptions {
  /** The session's `childEnv` (D29): only the names the declaration's `env` lists pass. */
  readonly childEnv?: Readonly<Record<string, string>>;
}

/** Makes one transport, one app-server, per session (D20). */
export type TransportFactory = (options: TransportOptions) => CodexTransport;

export type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe> & {
    env: Record<string, string>;
  },
) => ChildProcessWithoutNullStreams;

export interface StdioDeps {
  readonly spawn?: Spawn;
  /** The binary's absolute path; throws when it is missing (D14). */
  readonly binary?: () => string;
}

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** How long after `exit` the transport waits for stdout's last lines before it reports the exit. */
const DRAIN_MS = 1000;

class StdioTransport implements CodexTransport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private readonly notes: ((method: string, params: unknown) => void)[] = [];
  private readonly exits: ((exit: Exit) => void)[] = [];
  private readonly frames: ((frame: Frame) => void)[] = [];
  private requestHandler: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  private nextId = 1;
  private ended: Exit | undefined;

  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => this.receive(line));
    child.stderr.resume();
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => this.finish({ code: null, signal: null, error: error.message }));
    child.on('exit', (code, signal) => {
      const exit = { code, signal };
      if (child.stdout.readableEnded) {
        this.finish(exit);
        return;
      }
      const timer = setTimeout(() => this.finish(exit), DRAIN_MS);
      timer.unref();
      child.stdout.once('end', () => {
        clearTimeout(timer);
        this.finish(exit);
      });
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get exited(): boolean {
    return this.ended !== undefined;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.ended) return Promise.reject(exitError(this.ended));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.ended) return;
    this.write(params === undefined ? { method } : { method, params });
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
    this.frames.push(listener);
  }

  endInput(): void {
    this.child.stdin.end();
  }

  kill(): void {
    if (this.ended) return;
    this.child.kill('SIGKILL');
  }

  private write(message: Message): void {
    for (const listener of this.frames) listener({ direction: 'sent', message });
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    if (line.trim() === '') return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return;
    }
    for (const listener of this.frames) listener({ direction: 'received', message });
    if (message.method !== undefined && message.id !== undefined) {
      void this.answer(message.id, message.method, message.params);
      return;
    }
    if (message.method !== undefined) {
      for (const handler of this.notes) handler(message.method, message.params);
      return;
    }
    if (typeof message.id !== 'number') return;
    const call = this.pending.get(message.id);
    if (call === undefined) return;
    this.pending.delete(message.id);
    if (message.error !== undefined) {
      call.reject(new RpcFailure(message.error.code, message.error.message, message.error.data));
    } else call.resolve(message.result);
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    const handler = this.requestHandler;
    try {
      if (handler === undefined) throw new RpcFailure(-32601, `no handler for ${method}`);
      const result = await handler(method, params);
      if (!this.ended) this.write({ id, result });
    } catch (error) {
      if (this.ended) return;
      const failure =
        error instanceof RpcFailure
          ? { code: error.code, message: error.message }
          : { code: -32603, message: error instanceof Error ? error.message : String(error) };
      this.write({ id, error: failure });
    }
  }

  private finish(exit: Exit): void {
    if (this.ended) return;
    this.ended = exit;
    const error = exitError(exit);
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
    for (const handler of this.exits) handler(exit);
  }
}

function exitError(exit: Exit): Error {
  if (exit.error !== undefined)
    return new Error(`the Codex app-server did not start: ${exit.error}`);
  const how = exit.signal === null ? `code ${String(exit.code)}` : `signal ${exit.signal}`;
  return new Error(`the Codex app-server exited (${how})`);
}

/** The real factory: spawns the pinned binary with D15's environment for each session. */
export function stdioTransport(deps: StdioDeps = {}): TransportFactory {
  return (options) => {
    const command = (deps.binary ?? codexBinary)();
    const env = { ...childEnv(process.env, codex.env), ...pick(options.childEnv, codex.env) };
    const child = (deps.spawn ?? nodeSpawn)(command, CODEX_ARGS, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return new StdioTransport(child);
  };
}
