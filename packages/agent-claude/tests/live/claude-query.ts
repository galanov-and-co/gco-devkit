// A recording `query()` for Claude's live cases and record mode (D3): it calls the SDK's own `query()` and keeps, in
// order, each call's start, every user message the SDK reads from the prompt, every message it yields, the
// `accountInfo()` answer without its identifying fields, each `interrupt()`, `close()` and abort where it fell, and how
// the iterator ended.
import {
  query as sdkQuery,
  type AccountInfo,
  type Options,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { thrownEnd } from '../../../agent/tests/contract/record.js';
import { captureVendor } from '../../../agent/tests/live/processes.js';
import { keepTranscript } from './residue.js';

/** One entry of a Claude recording; `q` numbers the `query()` calls of the case from 0. */
export type ClaudeFrame =
  | { readonly q: number; readonly start: { readonly model?: string; readonly resume?: string } }
  | { readonly q: number; readonly in: SDKUserMessage }
  | { readonly q: number; readonly out: SDKMessage }
  | { readonly q: number; readonly accountInfo: AccountInfo }
  /** A control call the adapter made, where it fell among the messages: replay waits for it there. */
  | { readonly q: number; readonly call: 'interrupt' | 'close' | 'abort' }
  | { readonly q: number; readonly end: 'done' }
  | { readonly q: number; readonly end: 'throw'; readonly message: string; readonly code?: string };

export const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';

/** What the command line of the Claude CLI the SDK spawns holds: the SDK's platform package's name. */
export const VENDOR_COMMAND = 'claude-agent-sdk-';

/** The pinned SDK's version, from its own package.json (its `exports` hide the file from `require`). */
export const SDK_VERSION: string = (
  JSON.parse(
    readFileSync(
      join(dirname(fileURLToPath(import.meta.resolve(SDK_PACKAGE))), 'package.json'),
      'utf8',
    ),
  ) as { version: string }
).version;

/** The account fields a recording keeps: never the email or organization values. */
export function redactAccount(info: AccountInfo): AccountInfo {
  return {
    ...info,
    ...(info.email === undefined ? {} : { email: '<email>' }),
    ...(info.organization === undefined ? {} : { organization: '<organization>' }),
  };
}

export interface QueryRecorder {
  readonly query: typeof sdkQuery;
  readonly frames: ClaudeFrame[];
  /** The calls made, in order. */
  readonly queries: Query[];
  /** Each call's options, in order; never in a recording. */
  readonly options: (Options | undefined)[];
  /** Sets the listener, replacing any earlier one, called at each call's first assistant message (D3). */
  watchOutput(listener: () => void): void;
  reset(): void;
}

async function* tap(
  source: AsyncIterable<SDKUserMessage>,
  keep: (message: SDKUserMessage) => void,
): AsyncGenerator<SDKUserMessage> {
  for await (const message of source) {
    keep(message);
    yield message;
  }
}

export function recordingQuery(base: typeof sdkQuery = sdkQuery): QueryRecorder {
  const frames: ClaudeFrame[] = [];
  const queries: Query[] = [];
  const options: (Options | undefined)[] = [];
  let count = 0;
  let outputListener: () => void = () => undefined;
  const query = ((params: Parameters<typeof sdkQuery>[0]) => {
    const q = count++;
    options.push(params.options);
    const { model, resume } = params.options ?? {};
    frames.push({
      q,
      start: {
        ...(model === undefined ? {} : { model }),
        ...(resume === undefined ? {} : { resume }),
      },
    });
    const prompt =
      typeof params.prompt === 'string'
        ? params.prompt
        : tap(params.prompt, (message) => frames.push({ q, in: structuredClone(message) }));
    params.options?.abortController?.signal.addEventListener('abort', () =>
      frames.push({ q, call: 'abort' }),
    );
    const inner = base({ ...params, prompt });
    // Every Claude CLI a live case starts is started by a call that passes here: its pid goes to the
    // `AGENT_LIVE_PIDS` file (Phase 9 E2) at whichever of the three reads first finds it running.
    captureVendor(VENDOR_COMMAND);
    let first = true;
    let outputReported = false;
    const iterate = (async function* (): AsyncGenerator<SDKMessage, void> {
      try {
        for await (const message of inner) {
          if (first) {
            first = false;
            captureVendor(VENDOR_COMMAND);
          }
          if (message.type === 'system' && message.subtype === 'init')
            keepTranscript({
              configDir: params.options?.env?.['CLAUDE_CONFIG_DIR'],
              cwd: message.cwd,
              sessionId: message.session_id,
            });
          frames.push({ q, out: structuredClone(message) });
          // The call's first output, a built-in tool call included, which no harness event shows (D3).
          if (!outputReported && message.type === 'assistant') {
            outputReported = true;
            outputListener();
          }
          yield message;
        }
        frames.push({ q, end: 'done' });
      } catch (error) {
        frames.push({
          q,
          ...(thrownEnd(error) as { end: 'throw'; message: string; code?: string }),
        });
        throw error;
      } finally {
        captureVendor(VENDOR_COMMAND);
      }
    })();
    const wrapped = new Proxy(inner, {
      get(target, prop) {
        if (prop === Symbol.asyncIterator) return () => iterate;
        if (prop === 'next' || prop === 'return' || prop === 'throw') {
          const method = iterate[prop] as (...args: unknown[]) => unknown;
          return method.bind(iterate);
        }
        if (prop === 'interrupt' || prop === 'close') {
          const method = target[prop].bind(target);
          return () => {
            frames.push({ q, call: prop });
            return method();
          };
        }
        if (prop === 'accountInfo') {
          return async () => {
            const info = await target.accountInfo();
            frames.push({ q, accountInfo: redactAccount(info) });
            return info;
          };
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    queries.push(wrapped);
    return wrapped;
  }) as typeof sdkQuery;
  return {
    query,
    frames,
    queries,
    options,
    watchOutput: (listener) => {
      outputListener = listener;
    },
    reset: () => {
      frames.length = 0;
      queries.length = 0;
      options.length = 0;
      count = 0;
    },
  };
}

/** The messages the SDK yielded, in order, optionally of one call. */
export const outOf = (frames: readonly ClaudeFrame[], q?: number): SDKMessage[] =>
  frames.flatMap((f) => ('out' in f && (q === undefined || f.q === q) ? [f.out] : []));

/** The user messages the SDK read from the prompt. */
export const inOf = (frames: readonly ClaudeFrame[], q?: number): SDKUserMessage[] =>
  frames.flatMap((f) => ('in' in f && (q === undefined || f.q === q) ? [f.in] : []));

/** The `session_id` of each `system/init` message, in order, optionally of one call. */
export const initSessionIds = (frames: readonly ClaudeFrame[], q?: number): string[] =>
  outOf(frames, q).flatMap((m) =>
    m.type === 'system' && 'subtype' in m && m.subtype === 'init' ? [m.session_id] : [],
  );

/** The `tools` of the last `system/init` message. */
export function initTools(frames: readonly ClaudeFrame[]): string[] {
  const inits = outOf(frames).filter(
    (m): m is Extract<SDKMessage, { type: 'system'; subtype: 'init' }> =>
      m.type === 'system' && 'subtype' in m && m.subtype === 'init',
  );
  return [...(inits.at(-1)?.tools ?? [])];
}

interface Block {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly tool_use_id?: string;
  readonly is_error?: boolean;
  readonly content?: unknown;
  readonly text?: string;
}

const blocksOf = (message: SDKMessage): Block[] => {
  if (message.type !== 'assistant' && message.type !== 'user') return [];
  const content = (message.message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as Block[]) : [];
};

/** Each tool use the model made, with its result as the SDK reported it. */
export function toolUses(
  frames: readonly ClaudeFrame[],
): { name: string; isError: boolean | undefined; result: string }[] {
  const messages = outOf(frames);
  const results = new Map<string, Block>();
  for (const message of messages)
    for (const block of blocksOf(message))
      if (block.type === 'tool_result' && block.tool_use_id) results.set(block.tool_use_id, block);
  return messages.flatMap((message) =>
    blocksOf(message)
      .filter((block) => block.type === 'tool_use')
      .map((block) => {
        const result = results.get(block.id ?? '');
        const content = result?.content;
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? (content as Block[]).map((part) => part.text ?? '').join('')
              : '';
        return { name: block.name ?? '', isError: result?.is_error, result: text };
      }),
  );
}
