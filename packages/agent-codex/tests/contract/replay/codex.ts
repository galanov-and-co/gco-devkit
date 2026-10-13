// Codex's replay tier (D3, step 14): a transport double playing a recording's JSON-RPC frames into
// `createCodexHarness({ transport })`, and the tools a recorded session reports. Each spawn takes the next process
// section. A `sent` frame waits for the adapter's next message, whose request id then stands for the recorded one; a
// `received` frame waits until every earlier frame of every process is done (`seq`), so parallel app-servers play in
// the order they did live. A server request runs the adapter's handler, and its answer is compared with the recorded
// one. After the last frame a process recorded killed exits with its signal (`{ end: 'exit', signal }`); any other
// exits when its stdin ends (D20) or it is killed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { SessionSpec } from '../../../../agent/src/contracts.js';
import { codex } from '../../../../agent/src/declarations/codex.js';
import { RECORDINGS_DIR, type RecordingEnd } from '../../../../agent/tests/contract/record.js';
import { scrub } from '../../../../agent/tests/contract/scrub.js';
import type { ListMcpServerStatusResponse } from '../../../src/protocol/v2/ListMcpServerStatusResponse.js';
import {
  RpcFailure,
  type CodexTransport,
  type Exit,
  type Frame,
  type TransportFactory,
  type TransportOptions,
} from '../../../src/transport.js';
import { requestsOf, type CodexFrame } from '../../live/codex-transport.js';

interface StartParams {
  readonly sandbox?: string;
  readonly dynamicTools?: readonly { readonly name: string }[];
  readonly config?: { readonly features?: Readonly<Record<string, unknown>> };
}

/**
 * The tools a session's frames show (D10): ours, as the `thread/start` the vendor accepted declared them; the
 * built-in level's tools when the thread's shell is on, `read` in the read-only sandbox and `all` in
 * `workspace-write` (the list the model is sent is checked item by item by the mock-provider integration, step 13,
 * since no app-server frame carries it); and each connected MCP server's tools as the vendor's inventory reports
 * them, `<server>/<tool>`. At `workspace: true` an inherited server's tools are its own and are dropped, as Claude's.
 */
export function observedTools(frames: readonly CodexFrame[], spec: SessionSpec): string[] {
  const start = requestsOf(frames, 'thread/start')[0] as StartParams | undefined;
  if (start === undefined) return [];
  const level =
    start.config?.features?.['shell_tool'] === true
      ? start.sandbox === 'workspace-write'
        ? 'all'
        : 'read'
      : null;
  const builtins: readonly string[] = level === null ? [] : codex.tools[level].server;
  const ours = (start.dynamicTools ?? []).map((tool) => tool.name);
  const probe = frames.find((frame): frame is { probe: unknown } => 'probe' in frame)?.probe as
    Partial<ListMcpServerStatusResponse> | undefined;
  const mcp = (probe?.data ?? [])
    .filter((server) => server.runtimeStatus === 'connected')
    .filter((server) => !spec.workspace || Object.hasOwn(spec.mcp, server.name))
    .flatMap((server) => Object.keys(server.tools).map((tool) => `${server.name}/${tool}`));
  return [...builtins, ...ours, ...mcp];
}

/** One app-server process of a recording. */
export interface CodexSection {
  readonly process: number;
  readonly frames: readonly CodexFrame[];
  readonly end?: RecordingEnd;
}

/** A recording's process sections, from `tests/contract/recordings/codex/<name>.json` or another file. */
export function sectionsOf(file: string): CodexSection[] {
  const path = file.includes('/') ? file : join(RECORDINGS_DIR, 'codex', `${file}.json`);
  return (JSON.parse(readFileSync(path, 'utf8')) as { frames: CodexSection[] }).frames;
}

/** Every frame of every section, in spawn order: what `observedTools` reads. */
export const allFrames = (sections: readonly CodexSection[]): CodexFrame[] =>
  sections.flatMap((section) => section.frames);

/** A recorded message the adapter answered or sent differently in replay. */
export interface FrameMismatch {
  readonly process: number;
  readonly method: string;
  readonly recorded: unknown;
  readonly replayed: unknown;
}

export interface ReplayTransport {
  readonly transport: TransportFactory;
  /** Each spawn's options, in order. */
  readonly spawns: TransportOptions[];
  /** Each spawn's messages from the adapter, in order. */
  readonly sent: Record<string, unknown>[][];
  readonly mismatches: FrameMismatch[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A promise and the function that settles it. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** The recording's order across processes: a frame waits for every earlier frame of another process (`seq`). */
class Sequencer {
  /** The frames not yet done: `seq` to process. */
  private readonly pending = new Map<number, number>();
  private changed = gate();

  constructor(sections: readonly CodexSection[]) {
    for (const section of sections)
      for (const frame of section.frames)
        if (frame.seq !== undefined && !('probe' in frame))
          this.pending.set(frame.seq, section.process);
  }

  /** Waits for every earlier frame of another process, or for `ended`: a frame a never-spawned process holds back. */
  async turn(process: number, frame: CodexFrame, ended: Promise<void>): Promise<void> {
    const at = frame.seq;
    if (at === undefined) return;
    const blocked = () => [...this.pending].some(([seq, p]) => seq < at && p !== process);
    let over = false;
    void ended.then(() => (over = true));
    while (blocked() && !over) await Promise.race([this.changed.promise, ended]);
  }

  done(frame: CodexFrame): void {
    if (frame.seq === undefined) return;
    this.pending.delete(frame.seq);
    this.notify();
  }

  /** A process that exited plays nothing more: its frames hold no other process back. */
  release(process: number): void {
    for (const [seq, p] of this.pending) if (p === process) this.pending.delete(seq);
    this.notify();
  }

  private notify(): void {
    const changed = this.changed;
    this.changed = gate();
    changed.open();
  }
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** Ids the core or the adapter mint afresh each run, mapped one to one from recorded to replayed. */
class IdMap {
  private readonly ids = new Map<string, string>();

  /** Learns the uuids that differ at the same place in two values; false when one breaks the one-to-one map. */
  learn(recorded: unknown, replayed: unknown): boolean {
    let ok = true;
    const walk = (a: unknown, b: unknown): void => {
      if (typeof a === 'string' && typeof b === 'string') {
        if (!UUID.test(a) || !UUID.test(b)) {
          const inner = [parse(a), parse(b)];
          if (inner[0] !== undefined && inner[1] !== undefined && typeof inner[0] === 'object')
            walk(inner[0], inner[1]);
          return;
        }
        const known = this.ids.get(a);
        const taken = [...this.ids].some(([from, to]) => to === b && from !== a);
        if ((known !== undefined && known !== b) || taken) ok = false;
        else this.ids.set(a, b);
      } else if (Array.isArray(a) && Array.isArray(b)) {
        a.forEach((item, i) => walk(item, b[i]));
      } else if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const [key, value] of Object.entries(a))
          walk(value, (b as Record<string, unknown>)[key]);
      }
    };
    walk(recorded, replayed);
    return ok;
  }

  /** A copy with each recorded id, alone or inside a string, replaced by the replayed one. */
  map<T>(value: T): T {
    const walk = (inner: unknown): unknown => {
      if (typeof inner === 'string') {
        let out = inner;
        for (const [from, to] of this.ids) out = out.replaceAll(from, to);
        return out;
      }
      if (Array.isArray(inner)) return inner.map(walk);
      if (typeof inner !== 'object' || inner === null) return inner;
      return Object.fromEntries(Object.entries(inner).map(([key, v]) => [key, walk(v)]));
    };
    return walk(value) as T;
  }
}

/**
 * A copy with every `cwd` field's value replaced: the session's cwd, which the scrub need not reach. The node and the
 * package root, which name the checkout, are `<node>` and `<package>` in a recording and in a scrubbed replay alike.
 */
function machineFree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(machineFree);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === 'cwd' && typeof inner === 'string' ? '<cwd>' : machineFree(inner),
    ]),
  );
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** One spawn's double: the `CodexTransport` the adapter drives, playing one process section. */
class ReplayProcess implements CodexTransport {
  readonly pid: number;
  private readonly section: CodexSection;
  private readonly sequencer: Sequencer;
  private readonly replay: ReplayTransport;
  private readonly ids: IdMap;
  private readonly sentHere: Record<string, unknown>[];
  private readonly pending = new Map<number, Pending>();
  /** Recorded request id to the adapter's. */
  private readonly requestIds = new Map<unknown, number>();
  private readonly notes: ((method: string, params: unknown) => void)[] = [];
  private readonly exits: ((exit: Exit) => void)[] = [];
  private readonly frameListeners: ((frame: Frame) => void)[] = [];
  private handler: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  private nextId = 1;
  private consumed = 0;
  private arrived = gate();
  private ended: Exit | undefined;
  private readonly finished = gate();

  constructor(input: {
    section: CodexSection;
    sequencer: Sequencer;
    replay: ReplayTransport;
    ids: IdMap;
    pid: number;
  }) {
    this.section = input.section;
    this.sequencer = input.sequencer;
    this.replay = input.replay;
    this.ids = input.ids;
    this.pid = input.pid;
    this.sentHere = [];
    this.replay.sent.push(this.sentHere);
    void this.play();
  }

  get exited(): boolean {
    return this.ended !== undefined;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error('the Codex app-server exited'));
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
    this.handler = handler;
  }

  onExit(handler: (exit: Exit) => void): void {
    this.exits.push(handler);
  }

  onFrame(listener: (frame: Frame) => void): void {
    this.frameListeners.push(listener);
  }

  /** The app-server exits when its stdin ends (D20). */
  endInput(): void {
    this.finish({ code: 0, signal: null });
  }

  kill(): void {
    this.finish({ code: null, signal: 'SIGKILL' });
  }

  private write(message: Record<string, unknown>): void {
    for (const listener of this.frameListeners) listener({ direction: 'sent', message });
    this.sentHere.push(message);
    const arrived = this.arrived;
    this.arrived = gate();
    arrived.open();
  }

  /** The adapter's next message not yet matched to a `sent` frame, or `undefined` once exited. */
  private async nextSent(): Promise<Record<string, unknown> | undefined> {
    while (this.sentHere.length <= this.consumed) {
      if (this.ended) return undefined;
      await Promise.race([this.arrived.promise, this.finished.promise]);
    }
    return this.sentHere[this.consumed++];
  }

  private mismatch(method: string, recorded: unknown, replayed: unknown): void {
    this.replay.mismatches.push({ process: this.section.process, method, recorded, replayed });
  }

  private async play(): Promise<void> {
    const serverRequests = new Map<unknown, string>();
    const frames = this.section.frames;
    for (const [at, frame] of frames.entries()) {
      if ('probe' in frame) continue;
      // An exit, before this frame's turn or during it, leaves this frame and the rest unsent.
      await this.sequencer.turn(this.section.process, frame, this.finished.promise);
      if (this.ended) return this.unsent(frames.slice(at), serverRequests);
      if ('sent' in frame) {
        const message = await this.nextSent();
        if (message === undefined) return this.unsent(frames.slice(at), serverRequests);
        this.matchSent(frame.sent, message, serverRequests);
      } else if ('received' in frame) {
        this.deliver(this.ids.map(frame.received), serverRequests);
      }
      this.sequencer.done(frame);
    }
    const end = this.section.end;
    // Once the adapter has handled the last frame, a process killed live dies with its signal, and one that failed to
    // start fails. One that exited with no signal did so on its stdin's end (D20), so it waits for `endInput()`, as
    // does one still running when the case ended.
    if (end === undefined || (end.end === 'exit' && end.signal === null)) return;
    await new Promise((resolve) => setImmediate(resolve));
    if (end.end === 'exit') this.finish({ code: null, signal: end.signal });
    else this.finish({ code: null, signal: null, error: end.message });
  }

  /** Each recorded message the adapter never sent before the process ended. */
  private unsent(rest: readonly CodexFrame[], serverRequests: Map<unknown, string>): void {
    for (const frame of rest) {
      if (!('sent' in frame)) continue;
      const { method, id, params, result, error } = frame.sent;
      if (typeof method === 'string') this.mismatch(method, params, 'not sent');
      else
        this.mismatch(
          serverRequests.get(id) ?? 'answer',
          error === undefined ? result : { error },
          'not sent',
        );
    }
  }

  private matchSent(
    recorded: Readonly<Record<string, unknown>>,
    replayed: Record<string, unknown>,
    serverRequests: Map<unknown, string>,
  ): void {
    const method = recorded['method'];
    if (typeof method === 'string') {
      if (replayed['method'] !== method) {
        this.mismatch(method, method, replayed['method'] ?? replayed);
        return;
      }
      if (recorded['id'] !== undefined)
        this.requestIds.set(recorded['id'], replayed['id'] as number);
      // The adapter mints each message's `clientUserMessageId` afresh.
      this.ids.learn(
        (recorded['params'] as { clientUserMessageId?: unknown } | undefined)?.clientUserMessageId,
        (replayed['params'] as { clientUserMessageId?: unknown } | undefined)?.clientUserMessageId,
      );
      // The params the adapter controls, scrubbed as the recording was; the cwd names the machine that ran it.
      const want = machineFree(this.ids.map(recorded['params']));
      const got = machineFree(scrub(replayed['params']));
      if (!isDeepStrictEqual(want, got)) this.mismatch(method, want, got);
      return;
    }
    // An answer to a server request: compared with the recorded one, after the ids the run minted are learnt.
    const asked = serverRequests.get(recorded['id']) ?? 'answer';
    const want =
      recorded['error'] === undefined ? recorded['result'] : { error: recorded['error'] };
    const got = replayed['error'] === undefined ? replayed['result'] : { error: replayed['error'] };
    const consistent = this.ids.learn(want, got);
    if (
      replayed['id'] !== recorded['id'] ||
      !consistent ||
      JSON.stringify(this.ids.map(want)) !== JSON.stringify(got)
    )
      this.mismatch(asked, this.ids.map(want), got);
  }

  private deliver(
    message: Readonly<Record<string, unknown>>,
    serverRequests: Map<unknown, string>,
  ): void {
    for (const listener of this.frameListeners) listener({ direction: 'received', message });
    const method = message['method'];
    if (typeof method === 'string' && message['id'] !== undefined) {
      serverRequests.set(message['id'], method);
      void this.answer(message['id'], method, message['params']);
      return;
    }
    if (typeof method === 'string') {
      for (const handler of this.notes) handler(method, message['params']);
      return;
    }
    const id = this.requestIds.get(message['id']);
    const call = id === undefined ? undefined : this.pending.get(id);
    if (call === undefined) return;
    this.pending.delete(id!);
    const error = message['error'] as { code: number; message: string; data?: unknown } | undefined;
    if (error !== undefined) call.reject(new RpcFailure(error.code, error.message, error.data));
    else call.resolve(message['result']);
  }

  /** Runs the adapter's handler for a server request, as the real transport does, and sends its answer. */
  private async answer(id: unknown, method: string, params: unknown): Promise<void> {
    try {
      if (this.handler === undefined) throw new RpcFailure(-32601, `no handler for ${method}`);
      const result = await this.handler(method, params);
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
    this.finished.open();
    this.sequencer.release(this.section.process);
    const how =
      exit.error ?? (exit.signal === null ? `code ${String(exit.code)}` : `signal ${exit.signal}`);
    for (const call of this.pending.values())
      call.reject(new Error(`the Codex app-server exited (${how})`));
    this.pending.clear();
    for (const handler of this.exits) handler(exit);
  }
}

/** A transport factory over a recording's process sections (step 14): each spawn plays the next section. */
export function replayTransport(sections: readonly CodexSection[]): ReplayTransport {
  const sequencer = new Sequencer(sections);
  const ids = new IdMap();
  let spawned = 0;
  const replay: ReplayTransport = {
    spawns: [],
    sent: [],
    mismatches: [],
    transport: (options) => {
      replay.spawns.push(options);
      const section = sections[spawned] ?? { process: spawned, frames: [] };
      spawned += 1;
      return new ReplayProcess({ section, sequencer, replay, ids, pid: 100_000 + spawned });
    },
  };
  return replay;
}
