// Claude's replay double (step 3.12) and what both its contract files share. The double plays a recording's frames
// into `createClaudeHarness({ query })`: each `query()` call takes the next call's frames; an `in` frame waits for the
// adapter's next user message, whose uuid then stands for the recorded one in every later frame; a control-call
// frame waits for that call; each recorded `mcp__gco__*` tool use runs our MCP handler, its result compared with the
// recorded one. A recording ending `{ end: 'throw' }` throws its message, with its `code`; otherwise, after the last
// frame, the iterator stays open until `Query.close()`, as the CLI does (D20). The calls keep the recording's order
// across queries: a frame waits until every earlier frame of another call is done, so children started in parallel
// (D29 S1) report in the order they did live.
import type {
  AccountInfo,
  McpSdkServerConfigWithInstance,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SessionSpec } from '../../../../agent/src/contracts.js';
import { RECORDINGS_DIR } from '../../../../agent/tests/contract/record.js';
import { TOOL_SERVER } from '../../../src/options.js';
import { initTools, type ClaudeFrame } from '../../live/claude-query.js';

/**
 * The tools a session reported in its init message, as the contract compares them: ours without their
 * `mcp__gco__` prefix, the agent's own servers' as `<server>/<tool>`, and at `workspace: true` only, `Skill` and
 * every other server's tools dropped (L2 checks them), since there they are the ones the session inherits.
 */
export function observedTools(frames: readonly ClaudeFrame[], spec: SessionSpec): string[] {
  const servers = spec.tooling === 'full' ? Object.keys(spec.mcp) : [];
  return initTools(frames).flatMap((tool) => {
    if (tool.startsWith('mcp__gco__')) return [tool.slice('mcp__gco__'.length)];
    const server = servers.find((name) => tool.startsWith(`mcp__${name}__`));
    if (server !== undefined) return [`${server}/${tool.slice(`mcp__${server}__`.length)}`];
    // At the workspace the inherited servers' tools and `Skill` are the user's (D10); anywhere else they are a leak.
    if (spec.workspace && (tool.startsWith('mcp__') || tool === 'Skill')) return [];
    return [tool];
  });
}

/** A recorded tool result that our handler, replayed, answered differently. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ToolMismatch {
  readonly tool: string;
  readonly recorded: string;
  readonly replayed: string;
}

export interface ReplayQuery {
  readonly query: typeof sdkQuery;
  /** Every `query()` call's options, in order. */
  readonly options: Options[];
  /** The user messages the adapter pushed, per call. */
  readonly prompts: SDKUserMessage[][];
  readonly calls: { interrupt: number; close: number; abort: number };
  readonly mismatches: ToolMismatch[];
}

export interface ReplayGates {
  /** Holds the `accountInfo()` answer until it settles (D20's stop-during-guard case). */
  readonly accountInfo?: Promise<void>;
}

/** A recording's frames, from `tests/contract/recordings/claude/<name>.json` or another file. */
export function framesOf(file: string): ClaudeFrame[] {
  const path = file.includes('/') ? file : join(RECORDINGS_DIR, 'claude', `${file}.json`);
  return (JSON.parse(readFileSync(path, 'utf8')) as { frames: ClaudeFrame[] }).frames;
}

interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
}

const blocksOf = (message: SDKMessage): Block[] => {
  if (message.type !== 'assistant' && message.type !== 'user') return [];
  const content = (message.message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as Block[]) : [];
};

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as { text?: string }[]).map((part) => part.text ?? '').join('');
};

/** A frame the call's iterator plays, so the order across calls holds for it. */
const sequenced = (frame: ClaudeFrame): boolean =>
  'in' in frame || 'out' in frame || 'call' in frame || 'end' in frame;

/** The recording's order across `query()` calls: each played frame waits for every earlier one of another call. */
class Sequencer {
  private readonly at = new Map<ClaudeFrame, number>();
  private readonly frames: readonly ClaudeFrame[];
  /** The played frames not yet done, by their index in the recording. */
  private readonly pending = new Set<number>();
  private changed = gate();

  constructor(frames: readonly ClaudeFrame[]) {
    this.frames = frames;
    frames.forEach((frame, i) => {
      if (!sequenced(frame)) return;
      this.at.set(frame, i);
      this.pending.add(i);
    });
  }

  /** Resolves once no earlier frame of another call is pending. */
  async turn(frame: ClaudeFrame): Promise<void> {
    const i = this.at.get(frame)!;
    const blocked = () => [...this.pending].some((j) => j < i && this.frames[j]!.q !== frame.q);
    while (blocked()) await this.changed.promise;
  }

  done(frame: ClaudeFrame): void {
    this.pending.delete(this.at.get(frame)!);
    this.notify();
  }

  /** A call that ended or closed plays nothing more: its frames hold no other call back. */
  release(q: number): void {
    for (const i of this.pending) if (this.frames[i]!.q === q) this.pending.delete(i);
    this.notify();
  }

  private notify(): void {
    const changed = this.changed;
    this.changed = gate();
    changed.open();
  }
}

/** A promise and the function that settles it. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

class ReplayCall {
  private readonly frames: ClaudeFrame[];
  private readonly prompt: AsyncIterator<SDKUserMessage>;
  private readonly replay: ReplayQuery;
  private readonly index: number;
  private readonly options: Options;
  private readonly gates: ReplayGates;
  private readonly sequencer: Sequencer;
  private readonly uuids = new Map<string, string>();
  private readonly closed = gate();
  private readonly control = { interrupt: 0, close: 0, abort: 0 };
  private controlSeen = gate();
  private client: Promise<Client> | undefined;
  private isClosed = false;
  private pushed = gate();
  private consumed = 0;

  constructor(input: {
    frames: ClaudeFrame[];
    prompt: AsyncIterable<SDKUserMessage>;
    replay: ReplayQuery;
    index: number;
    options: Options;
    gates: ReplayGates;
    sequencer: Sequencer;
  }) {
    this.frames = input.frames;
    this.prompt = input.prompt[Symbol.asyncIterator]();
    this.replay = input.replay;
    this.index = input.index;
    this.options = input.options;
    this.gates = input.gates;
    this.sequencer = input.sequencer;
    this.options.abortController?.signal.addEventListener('abort', () => {
      this.replay.calls.abort += 1;
      this.saw('abort');
    });
    void this.readPrompt();
  }

  private saw(call: 'interrupt' | 'close' | 'abort'): void {
    this.control[call] += 1;
    const seen = this.controlSeen;
    this.controlSeen = gate();
    seen.open();
  }

  async accountInfo(): Promise<AccountInfo> {
    await this.gates.accountInfo;
    const frame = this.frames.find((f) => 'accountInfo' in f);
    if (frame && 'accountInfo' in frame) return frame.accountInfo;
    await this.closed.promise;
    throw new Error('the recording holds no accountInfo answer');
  }

  interrupt(): Promise<undefined> {
    this.replay.calls.interrupt += 1;
    this.saw('interrupt');
    return Promise.resolve(undefined);
  }

  close(): void {
    this.replay.calls.close += 1;
    this.isClosed = true;
    this.sequencer.release(this.index);
    this.saw('close');
    this.closed.open();
  }

  /** A copy with each string equal to a recorded uuid replaced by the one the adapter pushed in its place. */
  private mapped<T>(value: T): T {
    const walk = (inner: unknown): unknown => {
      if (typeof inner === 'string') return this.uuids.get(inner) ?? inner;
      if (Array.isArray(inner)) return inner.map(walk);
      if (typeof inner !== 'object' || inner === null) return inner;
      return Object.fromEntries(Object.entries(inner).map(([key, v]) => [key, walk(v)]));
    };
    return walk(value) as T;
  }

  /** Reads the prompt as the SDK does, as soon as the adapter pushes. */
  private async readPrompt(): Promise<void> {
    for (;;) {
      const next = await this.prompt.next();
      if (next.done) return;
      this.replay.prompts[this.index]!.push(next.value);
      const pushed = this.pushed;
      this.pushed = gate();
      pushed.open();
    }
  }

  /** The adapter's next user message not yet matched to an `in` frame, or `undefined` once closed. */
  private async nextPrompt(): Promise<SDKUserMessage | undefined> {
    const received = this.replay.prompts[this.index]!;
    while (received.length <= this.consumed) {
      if (this.isClosed) return undefined;
      await Promise.race([this.pushed.promise, this.closed.promise]);
    }
    return received[this.consumed++];
  }

  private async waitControl(
    call: 'interrupt' | 'close' | 'abort',
    count: number,
  ): Promise<boolean> {
    while (this.control[call] < count) {
      if (this.isClosed && call !== 'close') return false;
      await this.controlSeen.promise;
    }
    return true;
  }

  private async callTool(block: Block, results: Map<string, string>): Promise<void> {
    const name = (block.name ?? '').slice(`mcp__${TOOL_SERVER}__`.length);
    this.client ??= (async () => {
      const server = this.options.mcpServers?.[TOOL_SERVER] as McpSdkServerConfigWithInstance;
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(serverSide);
      const client = new Client({ name: 'replay', version: '1.0.0' });
      await client.connect(clientSide);
      return client;
    })();
    const client = await this.client;
    const answer = await client.callTool({
      name,
      arguments: (block.input ?? {}) as Record<string, unknown>,
    });
    const replayed = textOf(answer.content);
    const raw = results.get(block.id ?? '');
    if (raw === undefined) return;
    this.learnIds(name, raw, replayed);
    let recorded = raw;
    for (const [from, to] of this.uuids) recorded = recorded.replaceAll(from, to);
    if (recorded !== replayed) this.replay.mismatches.push({ tool: name, recorded, replayed });
  }

  /**
   * The core mints session and task ids afresh on each run: where a recorded result and its replay hold different
   * uuids at the same place, the replayed one stands for the recorded one in every later frame, as a pushed uuid does.
   * The map is one to one, and holds an id replayed as itself too: a recorded id met again with another replayed id,
   * or a replayed id already standing for another recorded one, is a mismatch.
   */
  private learnIds(tool: string, recorded: string, replayed: string): void {
    const parse = (text: string): unknown => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return undefined;
      }
    };
    const walk = (a: unknown, b: unknown): void => {
      if (typeof a === 'string' && typeof b === 'string') {
        if (!UUID.test(a) || !UUID.test(b)) return;
        const known = this.uuids.get(a);
        const taken = [...this.uuids].some(([from, to]) => to === b && from !== a);
        if ((known !== undefined && known !== b) || taken)
          this.replay.mismatches.push({ tool, recorded: a, replayed: b });
        else this.uuids.set(a, b);
      } else if (Array.isArray(a) && Array.isArray(b)) {
        a.forEach((item, i) => walk(item, b[i]));
      } else if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const [key, value] of Object.entries(a))
          walk(value, (b as Record<string, unknown>)[key]);
      }
    };
    walk(parse(recorded), parse(replayed));
  }

  async *iterate(): AsyncGenerator<SDKMessage, void> {
    try {
      yield* this.play();
    } finally {
      this.sequencer.release(this.index);
    }
  }

  private async *play(): AsyncGenerator<SDKMessage, void> {
    const results = new Map<string, string>();
    for (const frame of this.frames)
      if ('out' in frame)
        for (const block of blocksOf(frame.out))
          if (block.type === 'tool_result' && block.tool_use_id)
            results.set(block.tool_use_id, textOf(block.content));
    const counts = { interrupt: 0, close: 0, abort: 0 };
    for (const frame of this.frames) {
      if (sequenced(frame)) await this.sequencer.turn(frame);
      if ('in' in frame) {
        const pushed = await this.nextPrompt();
        if (pushed === undefined) return;
        if (frame.in.uuid && pushed.uuid) this.uuids.set(frame.in.uuid, pushed.uuid);
        this.sequencer.done(frame);
      } else if ('call' in frame) {
        counts[frame.call] += 1;
        if (!(await this.waitControl(frame.call, counts[frame.call]))) return;
        this.sequencer.done(frame);
      } else if ('out' in frame) {
        if (this.isClosed) return;
        const message = this.mapped(frame.out);
        // Done once the adapter asks for the next message, having handled this one; before a tool's handler runs,
        // which may wait on another call (a `session_create` on its children's acknowledgements).
        yield message;
        this.sequencer.done(frame);
        for (const block of blocksOf(message))
          if (block.type === 'tool_use' && block.name?.startsWith(`mcp__${TOOL_SERVER}__`))
            await this.callTool(block, results);
      } else if ('end' in frame && frame.end === 'throw') {
        const error = new Error(frame.message) as Error & { code?: string };
        if (frame.code !== undefined) error.code = frame.code;
        throw error;
      }
    }
    await this.closed.promise;
  }
}

/** A `query` double over a recording's frames (step 3.12). */
export function replayQuery(frames: readonly ClaudeFrame[], gates: ReplayGates = {}): ReplayQuery {
  let count = 0;
  const sequencer = new Sequencer(frames);
  const replay: ReplayQuery = {
    options: [],
    prompts: [],
    calls: { interrupt: 0, close: 0, abort: 0 },
    mismatches: [],
    query: (params: Parameters<typeof sdkQuery>[0]) => {
      const index = count++;
      const options = params.options ?? {};
      replay.options.push(options);
      replay.prompts.push([]);
      if (typeof params.prompt === 'string') throw new Error('the adapter passes a prompt stream');
      const call = new ReplayCall({
        frames: frames.filter((f) => f.q === index),
        prompt: params.prompt,
        replay,
        index,
        options,
        gates,
        sequencer,
      });
      const iterator = call.iterate();
      return Object.assign(iterator, {
        accountInfo: () => call.accountInfo(),
        interrupt: () => call.interrupt(),
        close: () => call.close(),
      }) as unknown as Query;
    },
  };
  return replay;
}
