/**
 * The Codex backend: `codex app-server`, JSON-RPC over stdio
 * (`backends/transport.ts`). Contract: phase-2-llm-backends.md's design
 * table and the runtime RFC §20 verified-premises table (Codex row),
 * confirmed against the protocol generated from the installed binary
 * (`codex app-server generate-ts --experimental`, codex-cli 0.153.4):
 * `initialize` takes `capabilities.experimentalApi`; `thread/start` /
 * `thread/resume` take `dynamicTools`, `sandbox`, `ephemeral` and a free
 * `config` map (`{ [key: string]: JsonValue }`, the same shape as
 * `config.toml`); `turn/start` takes `input`; the server calls back with
 * `item/tool/call` (`params: DynamicToolCallParams`) for a `dynamicTools`
 * call, answered with `DynamicToolCallResponse`; `turn/completed` carries
 * the finished `Turn` (`status`, `error`); usage arrives on
 * `thread/tokenUsage/updated` (`ThreadTokenUsage.last`: a
 * `TokenUsageBreakdown`, the exact shape `usage.ts`'s `CodexUsage` mirrors).
 *
 * Issue encountered (recorded per the phase brief): the generated protocol
 * types show `hooks off` and `project_doc_max_bytes: 0` as *prose* in the
 * runtime RFC (§20), not as named fields on `ThreadStartParams`/`Config` —
 * both are almost certainly real `config.toml` keys reachable through the
 * generic `config` map, but this phase's effort budget did not turn up
 * their exact names in the generated types (the `Config` struct's own
 * literal fields stop before any `hooks`/`project_doc` key, and the rest is
 * a `{ [key: string]: JsonValue }` catch-all matching arbitrary
 * `config.toml` overrides). This backend sets what it could confirm
 * (`sandbox`, `ephemeral`, `model_reasoning_effort`, `mcp_servers`) and
 * leaves the two unconfirmed keys to `vendorOptions.codex.config` for a
 * caller (or a later probe-informed change) to supply; probe (a) is the
 * empirical check the runtime RFC §20 already calls for ("a gap is a
 * package change or a documented residual").
 */
import { toCodex } from '../effort.js';
import { classifyError } from '../errors.js';
import type {
  ClassifiedError,
  McpServerSpec,
  PromptArgs,
  Tool,
  ToolResult,
  TurnEvent,
} from '../types.js';
import { normalise } from '../usage.js';
import {
  CodexTransport,
  type CodexTransportLike,
  type CodexTransportOptions,
} from './transport.js';

interface DynamicToolFunctionSpec {
  type: 'function';
  name: string;
  description: string;
  inputSchema: unknown;
  deferLoading?: boolean;
}

function toDynamicTools(tools: Tool[] | undefined): DynamicToolFunctionSpec[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    // The tools this package hands over must be visible on turn one (the
    // Claude side sets `alwaysLoad: true` for the same reason); Codex's
    // inverse flag is `deferLoading`, so it is explicitly false rather than
    // left to whatever the server defaults to.
    deferLoading: false,
  }));
}

function toMcpServersConfig(mcp: McpServerSpec[] | undefined): Record<string, unknown> | undefined {
  if (!mcp || mcp.length === 0) return undefined;
  const servers: Record<string, unknown> = {};
  for (const spec of mcp) {
    servers[spec.name] = { command: spec.command, args: spec.args ?? [], env: spec.env ?? {} };
  }
  return servers;
}

function toCallToolContent(result: ToolResult): { content: unknown[] } {
  if (typeof result === 'string') {
    return { content: [{ type: 'inputText', text: result }] };
  }
  // The caller's own MCP-style content blocks; forwarded as-is inside the
  // dynamic-tool response's `contentItems`-shaped array. A block whose
  // `type` is not one of Codex's three (`inputText`/`inputImage`/
  // `inputAudio`) is passed through verbatim rather than dropped — Codex
  // ignores what it does not recognise, matching the vendor's own advice to
  // ignore unknown message members.
  return { content: result.content };
}

/** Build the `thread/start` (or `thread/resume`) params for one `prompt()` call. Exported for unit tests to assert the option mapping directly. */
export function buildThreadParams(args: PromptArgs): Record<string, unknown> {
  const tooling = args.tooling ?? {};
  const builtin = tooling.builtin ?? true;
  const vendor = (args.vendorOptions?.['codex'] as Record<string, unknown> | undefined) ?? {};
  const vendorConfig = (vendor['config'] as Record<string, unknown> | undefined) ?? {};

  const config: Record<string, unknown> = {
    model_reasoning_effort: toCodex(args.effort),
    ...(toMcpServersConfig(tooling.mcp) ? { mcp_servers: toMcpServersConfig(tooling.mcp) } : {}),
    ...vendorConfig,
  };

  const params: Record<string, unknown> = {
    model: args.model,
    config,
    dynamicTools: toDynamicTools(tooling.tools),
  };

  if (!builtin) {
    // The vendor premises table's `builtin: false` row for Codex:
    // `--sandbox read-only`, `--ephemeral`.
    params['sandbox'] = 'read-only';
    params['ephemeral'] = true;
  }

  return { ...params, ...vendor, config };
}

interface DynamicToolCallParams {
  threadId: string;
  turnId: string;
  callId: string;
  namespace: string | null;
  tool: string;
  arguments: unknown;
}

interface TurnErrorShape {
  message: string;
  codexErrorInfo: unknown;
}

/** Mirrors `TokenUsageBreakdown` from the app-server protocol (generated from codex-cli 0.153.4) — named fields so usage math reads without `noPropertyAccessFromIndexSignature` friction. */
interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

interface ThreadItemLike {
  type: string;
  text?: string;
}

/**
 * A minimal pull-based single-consumer queue: notification/request handlers
 * push, `run()`'s generator pulls. A failed turn is always reported as a
 * `TurnEvent` `error` (`push` then `finish`, never a thrown rejection) —
 * `classifyError` always returns a value, never throws — so the queue itself
 * has no separate failure channel to keep in sync.
 */
class EventQueue<T> {
  private readonly items: T[] = [];
  private waiting: ((item: T) => void) | undefined;
  private finished = false;

  push(item: T): void {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve(item);
      return;
    }
    this.items.push(item);
  }

  /**
   * Ends the stream. Every call site in this file pushes the turn's final
   * event (`done` or `error`) immediately before calling `finish()`, in the
   * same synchronous step — so by the time `finish()` runs, that `push()`
   * has already delivered the item to a waiting consumer (or queued it) and
   * cleared `waiting`. `finish()` therefore only needs to set the flag the
   * top of `stream()`'s loop checks; it never needs to wake a waiter itself.
   */
  finish(): void {
    this.finished = true;
  }

  async *stream(): AsyncGenerator<T> {
    for (;;) {
      if (this.items.length > 0) {
        yield this.items.shift() as T;
        continue;
      }
      if (this.finished) {
        return;
      }
      const item = await new Promise<T>((resolve) => {
        this.waiting = resolve;
      });
      yield item;
    }
  }
}

/** Run one `prompt()` call against the Codex backend. `transport` is injectable for unit tests. */
export async function* run(
  args: PromptArgs,
  transport?: CodexTransportLike,
  options?: CodexTransportOptions,
): AsyncGenerator<TurnEvent> {
  const t = transport ?? new CodexTransport(options);
  const queue = new EventQueue<TurnEvent>();
  const toolByName = new Map((args.tooling?.tools ?? []).map((tool) => [tool.name, tool]));
  let latestUsage: TokenUsageBreakdown | undefined;

  t.onRequest('item/tool/call', (rawParams, id) => {
    const params = rawParams as DynamicToolCallParams;
    const tool = toolByName.get(params.tool);
    if (!tool) {
      t.respondError(id, { code: -32602, message: `unknown tool: ${params.tool}` });
      return;
    }
    queue.push({
      kind: 'tool_call',
      name: params.tool,
      args: (params.arguments as Record<string, unknown>) ?? {},
    });
    // `.then(() => tool.handler(...))` rather than
    // `Promise.resolve(tool.handler(...))`: the latter evaluates
    // `tool.handler(...)` eagerly, so a handler that throws *synchronously*
    // (most of them, for a validation error) would throw here instead of
    // producing a rejected promise the `.catch` below can reach.
    Promise.resolve()
      .then(() => tool.handler((params.arguments as Record<string, unknown>) ?? {}))
      .then((result) => {
        const content = toCallToolContent(result);
        const text = typeof result === 'string' ? result : JSON.stringify(result.content);
        queue.push({ kind: 'tool_result', name: params.tool, result: text });
        t.respond(id, { contentItems: content.content, success: true });
        return undefined;
      })
      .catch((error: unknown) => {
        t.respond(id, {
          contentItems: [
            { type: 'inputText', text: error instanceof Error ? error.message : String(error) },
          ],
          success: false,
        });
      });
  });

  t.onNotification('item/completed', (rawParams) => {
    const params = rawParams as { item: ThreadItemLike };
    if (params.item.type === 'agentMessage' && params.item.text) {
      queue.push({ kind: 'text', text: params.item.text });
    }
  });

  t.onNotification('thread/tokenUsage/updated', (rawParams) => {
    const params = rawParams as { tokenUsage: { last: TokenUsageBreakdown } };
    latestUsage = params.tokenUsage.last;
  });

  t.onNotification('turn/completed', (rawParams) => {
    const params = rawParams as { turn: { status: string; error: TurnErrorShape | null } };
    if (params.turn.status === 'failed' && params.turn.error) {
      queue.push({ kind: 'error', classified: classifyTurnError(params.turn.error) });
      queue.finish();
      return;
    }
    const usage = latestUsage ?? {
      totalTokens: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
    };
    queue.push({
      kind: 'done',
      usage: normalise({
        provider: 'codex',
        model: args.model,
        totalTokens: usage.totalTokens ?? 0,
        inputTokens: usage.inputTokens ?? 0,
        cachedInputTokens: usage.cachedInputTokens ?? 0,
        cacheWriteInputTokens: usage.cacheWriteInputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        reasoningOutputTokens: usage.reasoningOutputTokens ?? 0,
      }),
    });
    queue.finish();
  });

  t.onNotification('error', (rawParams) => {
    queue.push({
      kind: 'error',
      classified: classifyError({ provider: 'codex', info: null, cause: rawParams }),
    });
    queue.finish();
  });

  void (async () => {
    try {
      await t.request('initialize', {
        clientInfo: { name: '@galanov-and-co/llm', title: '@galanov-and-co/llm', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });

      const threadParams = buildThreadParams(args);
      let threadResponse: { thread: { id: string } };
      if (args.resumeId) {
        // `ThreadResumeParams` (generated from codex-cli 0.153.4) has no
        // `dynamicTools` field — only `thread/start` does (runtime RFC §20's
        // premises-still-to-verify list; phase-2-llm-backends.md step 2.5
        // probe (d) settles whether a resumed thread keeps the tools from
        // its start or needs the §18 fallback). Strip it here rather than
        // send a field the protocol does not declare.
        const resumeParams: Record<string, unknown> = { ...threadParams };
        delete resumeParams['dynamicTools'];
        threadResponse = await t.request<{ thread: { id: string } }>('thread/resume', {
          threadId: args.resumeId,
          ...resumeParams,
        });
      } else {
        threadResponse = await t.request<{ thread: { id: string } }>('thread/start', threadParams);
      }

      queue.push({ kind: 'init', vendorSessionId: threadResponse.thread.id });

      await t.request('turn/start', {
        threadId: threadResponse.thread.id,
        input: [{ type: 'text', text: args.input, text_elements: [] }],
      });
    } catch (error) {
      queue.push({ kind: 'error', classified: classifyError(error) });
      queue.finish();
    }
  })();

  try {
    yield* queue.stream();
  } finally {
    if (!transport) {
      t.close();
    }
  }
}

function classifyTurnError(error: TurnErrorShape): ClassifiedError {
  const info = typeof error.codexErrorInfo === 'string' ? error.codexErrorInfo : null;
  return classifyError({ provider: 'codex', info, cause: error });
}
