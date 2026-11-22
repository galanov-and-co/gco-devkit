// A recording transport factory for Codex's live cases and record mode (D3): it wraps the real stdio transport and
// keeps, per app-server spawn in order, every frame sent and received and how the process ended. It appends each
// spawn's pid to the file `AGENT_LIVE_PIDS` names (processes.ts), registers each
// rollout a `thread/start` or `thread/resume` answer names for the file's teardown, and calls the output listener at each spawn's first output: its first agent text or output item (D3).
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { RecordingEnd } from '../../../agent/tests/contract/record.js';
import { minimiseConfigRead, ServerNames } from '../../../agent/tests/contract/scrub.js';
import { appendCaptured } from '../../../agent/tests/live/processes.js';
import {
  stdioTransport,
  type CodexTransport,
  type Exit,
  type TransportFactory,
  type TransportOptions,
} from '../../src/transport.js';
import { keepRollout } from './residue.js';

export const CODEX_PACKAGE = '@openai/codex';

/** The pinned CLI's version, from its own package.json. */
export const CODEX_VERSION: string = (
  createRequire(import.meta.url)(`${CODEX_PACKAGE}/package.json`) as { version: string }
).version;

/**
 * One frame on the wire, as the adapter sent or received it; or the recorder's own `mcpServerStatus/list` answer,
 * the vendor's report of the thread's MCP tools, which no adapter frame carries and replay never sends. `seq` is the
 * frame's place among every spawn's frames, so replay keeps the order across app-servers (D29 S1's parallel children).
 */
export type CodexFrame = (
  | { readonly sent: Readonly<Record<string, unknown>> }
  | { readonly received: Readonly<Record<string, unknown>> }
  | { readonly probe: unknown }
) & { readonly seq?: number };

/** The recorder's probe: the thread's MCP inventory, asked at each spawn's first `turn/started`. */
export const PROBE_METHOD = 'mcpServerStatus/list';

/** One app-server process's frames and how it ended. */
export interface Spawned {
  readonly options: TransportOptions;
  readonly frames: CodexFrame[];
  pid: number | undefined;
  end?: RecordingEnd;
}

/** The notification and item types that are a turn's output (D3): text, or a tool call, built-in ones included. */
const OUTPUT_ITEMS = new Set([
  'agentMessage',
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'imageView',
]);

function isOutput(message: Record<string, unknown>): boolean {
  if (message['method'] === 'item/agentMessage/delta') return true;
  if (message['method'] !== 'item/started') return false;
  const item = (message['params'] as { item?: { type?: string } } | undefined)?.item;
  return item?.type !== undefined && OUTPUT_ITEMS.has(item.type);
}

export interface CodexRecorder {
  readonly transport: TransportFactory;
  /** Every spawn, in order. */
  readonly spawns: Spawned[];
  /** Every frame of every spawn, in order of spawn. */
  frames(): CodexFrame[];
  /** The live transports, in spawn order. */
  readonly transports: CodexTransport[];
  /** Sets the listener, replacing any earlier one, called at each spawn's first output (D3). */
  watchOutput(listener: () => void): void;
  reset(): void;
}

/** The home a session's rollout is under: its `CODEX_HOME`, or the process's, or `~/.codex` (the adapter's rule). */
function homeOf(options: TransportOptions): string {
  return options.childEnv?.['CODEX_HOME'] || process.env['CODEX_HOME'] || join(homedir(), '.codex');
}

export function recordingTransport(base: TransportFactory = stdioTransport()): CodexRecorder {
  const spawns: Spawned[] = [];
  const transports: CodexTransport[] = [];
  let seq = 0;
  // The machine's MCP server names, as `server-<n>` throughout one recording (D3).
  const servers = new ServerNames();
  let outputListener: () => void = () => undefined;
  const transport: TransportFactory = (options) => {
    const spawned: Spawned = { options, frames: [], pid: undefined };
    spawns.push(spawned);
    const inner = base(options);
    spawned.pid = inner.pid;
    // Every app-server a live Codex case spawns passes here: its pid goes to the `AGENT_LIVE_PIDS` file (Phase 9 E2).
    if (inner.pid !== undefined) appendCaptured(inner.pid);
    transports.push(inner);
    const requests = new Map<unknown, string>();
    let outputReported = false;
    let probed = false;
    inner.onFrame((frame) => {
      const raw = structuredClone(frame.message) as Record<string, unknown>;
      // A received answer's request; a sent answer's id is the server's, in another id space.
      const method =
        frame.direction === 'received' && raw['method'] === undefined
          ? requests.get(raw['id'])
          : undefined;
      // The machine's config stays off the recording: the adapter reads only the server names (D11), kept as
      // placeholders.
      if (method === 'config/read' && 'result' in raw) {
        raw['result'] = minimiseConfigRead(raw['result']);
        servers.learn(
          Object.keys((raw['result'] as { config: { mcp_servers: object } }).config.mcp_servers),
        );
      }
      const message = servers.apply(raw);
      if (frame.direction === 'sent') {
        if (typeof message['method'] === 'string' && message['id'] !== undefined)
          requests.set(message['id'], message['method']);
        // The probe's own request is not the adapter's: the answer alone is kept, below.
        if (message['method'] !== PROBE_METHOD) spawned.frames.push({ sent: message, seq: seq++ });
        return;
      }
      if (message['method'] === undefined && requests.get(message['id']) === PROBE_METHOD) {
        spawned.frames.push({
          probe: message['result'] ?? { error: message['error'] },
          seq: seq++,
        });
        return;
      }
      spawned.frames.push({ received: message, seq: seq++ });
      if (!probed && message['method'] === 'turn/started') {
        probed = true;
        const threadId = (message['params'] as { threadId?: string } | undefined)?.threadId;
        // A session that closes first rejects it: the case then sees no MCP tools and fails, never passes silently.
        inner
          .request(PROBE_METHOD, { threadId, detail: 'toolsAndAuthOnly' })
          .catch(() => undefined);
      }
      if (method === 'thread/start' || method === 'thread/resume') {
        const thread = (message['result'] as { thread?: { id: string; path: string | null } })
          ?.thread;
        if (thread?.path)
          keepRollout({ file: thread.path, home: homeOf(options), threadId: thread.id });
      }
      if (!outputReported && isOutput(message)) {
        outputReported = true;
        outputListener();
      }
    });
    inner.onExit((exit: Exit) => {
      spawned.end =
        exit.error !== undefined
          ? { end: 'throw', message: exit.error }
          : { end: 'exit', signal: exit.signal };
    });
    return inner;
  };
  return {
    transport,
    spawns,
    transports,
    frames: () => spawns.flatMap((spawned) => spawned.frames),
    watchOutput: (listener) => {
      outputListener = listener;
    },
    reset: () => {
      servers.reset();
      spawns.length = 0;
      transports.length = 0;
      seq = 0;
    },
  };
}

/** The messages one direction carried, optionally of one spawn. */
export const sentOf = (frames: readonly CodexFrame[]): Record<string, unknown>[] =>
  frames.flatMap((frame) => ('sent' in frame ? [frame.sent as Record<string, unknown>] : []));
export const receivedOf = (frames: readonly CodexFrame[]): Record<string, unknown>[] =>
  frames.flatMap((frame) =>
    'received' in frame ? [frame.received as Record<string, unknown>] : [],
  );

/** The params of each request of `method` the adapter sent. */
export const requestsOf = (
  frames: readonly CodexFrame[],
  method: string,
): Record<string, unknown>[] =>
  sentOf(frames)
    .filter((message) => message['method'] === method && message['id'] !== undefined)
    .map((message) => message['params'] as Record<string, unknown>);

/** The answer to each request of `method`, in order. */
export function answersOf(frames: readonly CodexFrame[], method: string): unknown[] {
  const ids = new Set(
    sentOf(frames)
      .filter((message) => message['method'] === method && message['id'] !== undefined)
      .map((message) => message['id']),
  );
  return receivedOf(frames)
    .filter((message) => message['method'] === undefined && ids.has(message['id']))
    .map((message) => message['result'] ?? { error: message['error'] });
}

/** The notifications of `method` the server sent. */
export const notificationsOf = (
  frames: readonly CodexFrame[],
  method: string,
): Record<string, unknown>[] =>
  receivedOf(frames)
    .filter((message) => message['method'] === method && message['id'] === undefined)
    .map((message) => message['params'] as Record<string, unknown>);

/** The server requests of `method`, with the adapter's answer to each. */
export function serverRequestsOf(
  frames: readonly CodexFrame[],
  method: string,
): { params: unknown; answer: unknown }[] {
  const sent = sentOf(frames);
  return receivedOf(frames)
    .filter((message) => message['method'] === method && message['id'] !== undefined)
    .map((message) => {
      const reply = sent.find(
        (frame) => frame['method'] === undefined && frame['id'] === message['id'],
      );
      return { params: message['params'], answer: reply?.['result'] ?? reply?.['error'] };
    });
}

/**
 * Whether a completed MCP call item carries what the echo server's `ping` answers: `pong` and the text it was given.
 * Its `result` and its `error` both, since a refused call carries its message in `error`.
 */
export const reachedEcho = (item: Record<string, unknown>, text: string): boolean => {
  const answer = JSON.stringify({ result: item['result'] ?? null, error: item['error'] ?? null });
  return answer.includes('pong') || answer.includes(text);
};
