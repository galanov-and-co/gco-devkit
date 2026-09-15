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
 *
 * Second issue, found while measuring decisions.md D5's ceilings (Phase 2's
 * probes, `LLM_PROBE=1`): a tool call to an *external* MCP server
 * (`tooling.mcp`) is gated behind approval, and the runtime RFC's literal
 * `approvalPolicy: 'never'` does not open that gate — it slams it. Measured
 * on the raw JSON-RPC protocol against codex-cli 0.153.4: under `'never'`
 * the app-server asks nobody and hands the model the tool result "MCP tool
 * call requires approval, but approval policy is never", so every
 * `tooling.mcp` call fails and no client handler can intervene. Under
 * `'on-request'` the same call arrives as a generic
 * `mcpServer/elicitation/request` tagged `_meta.codex_approval_kind:
 * 'mcp_tool_call'` (undocumented in the generated protocol types, found by
 * inspecting that traffic), which `run()` accepts on the spot — and the
 * result comes back intact. Both changes are therefore one fix:
 * `buildThreadParams` sends `'on-request'`, and `run()` answers every
 * approval-shaped request itself — handed MCP tools accepted, exec and
 * apply-patch declined — so nothing waits on a human and nothing escalates.
 * `tooling.tools`' `dynamicTools` route was never affected either way: it
 * arrives as `item/tool/call` and never passes through approval.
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

function toMcpServersConfig(
  mcp: McpServerSpec[] | undefined,
  maxResultTokens: number | undefined,
): Record<string, unknown> | undefined {
  if (!mcp || mcp.length === 0) return undefined;
  const servers: Record<string, unknown> = {};
  for (const spec of mcp) {
    const server: Record<string, unknown> = {
      command: spec.command,
      args: spec.args ?? [],
      env: spec.env ?? {},
    };
    // `mcp_servers.<id>.output_token_limit`, the server-level form probe (b)'s
    // raised leg actually exercised (the config reference also documents a
    // per-tool `tools.<tool>.output_token_limit`, which this package does not
    // use: a server's tool names are not known until it starts). Codex
    // truncated nothing at any size probe (b) tried, so this raise has never
    // been observed to change an outcome — it is set for symmetry with
    // Claude, where the equivalent decides whether the result arrives at all.
    if (maxResultTokens !== undefined) {
      server['output_token_limit'] = maxResultTokens;
    }
    servers[spec.name] = server;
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
  const mcpServers = toMcpServersConfig(tooling.mcp, tooling.maxResultTokens);

  const config: Record<string, unknown> = {
    model_reasoning_effort: toCodex(args.effort),
    ...(mcpServers ? { mcp_servers: mcpServers } : {}),
    ...vendorConfig,
  };

  const params: Record<string, unknown> = {
    model: args.model,
    config,
    dynamicTools: toDynamicTools(tooling.tools),
    // Runtime RFC §20 asks that "nothing may wait on an interactive
    // approval", and names `approvalPolicy: 'never'` as the way to get it on
    // Codex. That literal setting cannot be used here, measured against
    // codex-cli 0.153.4: under `'never'` a tool call to a server handed
    // through `tooling.mcp` is refused by the app-server itself, with the
    // text "MCP tool call requires approval, but approval policy is never"
    // returned to the model as the tool's result — and the client is never
    // asked, so no handler can rescue it. Driving the raw JSON-RPC protocol
    // both ways settles it: `'never'` produces zero client requests and that
    // refusal; `'on-request'` produces one `mcpServer/elicitation/request`
    // per call, which the handler in `run()` below accepts on the spot, and
    // the tool result comes back intact. (`tooling.tools`' `dynamicTools`
    // route is unaffected either way — it arrives as `item/tool/call` and
    // never passes through approval at all.)
    //
    // So the RFC's *requirement* is met by the handlers, not by the policy:
    // every approval-shaped request this package can receive is answered
    // immediately and programmatically — handed MCP tools accepted, exec and
    // apply-patch declined — and nothing ever waits on a human. Escalation
    // beyond the sandbox is refused by those handlers rather than by the
    // policy string.
    approvalPolicy: 'on-request',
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
  // `vendorOptions.env` reaches Claude's spawned process (`backends/claude.ts`
  // spreads it into `options.env`); the equivalent here is the transport's
  // own `env` — spread `process.env`, then any caller-supplied
  // `CodexTransportOptions.env` (tests), then `vendorOptions.env` on top,
  // since that is the caller's most specific request. Only applies when this
  // function owns the transport — an injected transport already has its
  // environment fixed by whoever constructed it.
  const vendorEnv = (args.vendorOptions?.['env'] as Record<string, string> | undefined) ?? {};
  const t =
    transport ??
    new CodexTransport({
      ...options,
      env: { ...process.env, ...options?.env, ...vendorEnv },
    });
  const queue = new EventQueue<TurnEvent>();
  const toolByName = new Map((args.tooling?.tools ?? []).map((tool) => [tool.name, tool]));
  let latestUsage: TokenUsageBreakdown | undefined;
  // Every call site that ends the turn (success, failure, a bare `error`
  // notification the app-server won't retry, or the transport closing
  // unexpectedly) goes through this so the queue is only ever finished once,
  // whichever of those reaches first — including the "child died mid-turn"
  // case `onClose` below reports, which nothing else would ever settle.
  let settled = false;
  function settle(event: TurnEvent): void {
    if (settled) return;
    settled = true;
    queue.push(event);
    queue.finish();
  }

  // Runtime RFC §20: "nothing may wait on an interactive approval". Under
  // `approvalPolicy: 'on-request'` (see `buildThreadParams` for why the
  // literal `'never'` is unusable) these are the requests that carry an
  // escalation past the sandbox, and this package refuses every one of them
  // on the spot — that refusal, not the policy string, is the fence. A
  // request-shaped message left unanswered would fall through the
  // transport's generic `-32601` (method not found), a protocol-level error
  // the app-server is not guaranteed to treat as "carry on" rather than
  // "abort the turn", so each gets its own well-formed deny. None of these
  // ever reach `queue` — a denial is not a turn event.
  t.onRequest('item/commandExecution/requestApproval', (_params, id) => {
    t.respond(id, { decision: 'decline' });
  });
  t.onRequest('item/fileChange/requestApproval', (_params, id) => {
    t.respond(id, { decision: 'decline' });
  });
  t.onRequest('applyPatchApproval', (_params, id) => {
    t.respond(id, {
      decision: {
        denied: {
          rejection:
            'auto-denied: this session answers approvals programmatically and grants no escalation',
        },
      },
    });
  });
  t.onRequest('execCommandApproval', (_params, id) => {
    t.respond(id, {
      decision: {
        denied: {
          rejection:
            'auto-denied: this session answers approvals programmatically and grants no escalation',
        },
      },
    });
  });
  t.onRequest('item/tool/requestUserInput', (_params, id) => {
    // No structured "decline" exists for this method — an empty answer map
    // is the closest analogue (Params/Response generated from codex-cli
    // 0.153.4's app-server protocol).
    t.respond(id, { answers: {} });
  });
  t.onRequest('mcpServer/elicitation/request', (rawParams, id) => {
    // Codex overloads this generic MCP-elicitation RPC for a second,
    // undocumented purpose: gating an *external* MCP server's tool call
    // behind approval (as opposed to a `dynamicTools` call, which arrives
    // as `item/tool/call` and is answered by this package directly, never
    // going through this gate at all). Found empirically by logging the
    // app-server's raw JSON-RPC traffic against a real `mcp_servers` config:
    // the request carries `_meta: { codex_approval_kind: 'mcp_tool_call',
    // ... }`, absent from the generated protocol types. It arrives only
    // under `approvalPolicy: 'on-request'` (see `buildThreadParams` for the
    // measurement); under `'never'` the app-server refuses the call itself
    // and this handler is never reached, so `tooling.mcp`'s MCP-server route
    // produced no usable result through this package until the policy and
    // this handler were fixed together (`tooling.tools`'
    // `dynamicTools` route was unaffected, since it never reaches this
    // handler). Accept it, the same way `item/tool/call`'s in-process
    // handler always answers immediately with no human involved (runtime
    // RFC §20: "nothing may wait on an interactive approval").
    const params = rawParams as { _meta?: { codex_approval_kind?: string } };
    if (params._meta?.codex_approval_kind === 'mcp_tool_call') {
      t.respond(id, { action: 'accept', content: null, _meta: null });
      return;
    }
    // A genuine MCP elicitation (a tool asking the model/user a follow-up
    // question mid-call) — no human to ask, decline as before.
    t.respond(id, { action: 'decline', content: null, _meta: null });
  });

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
      settle({ kind: 'error', classified: classifyTurnError(params.turn.error) });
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
    settle({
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
  });

  t.onNotification('error', (rawParams) => {
    // `ErrorNotification` (generated from codex-cli 0.153.4's app-server
    // protocol): `{ error: TurnError, willRetry: boolean, threadId, turnId }`.
    // Two bugs this replaces: (1) `info: null` here discarded the actual
    // `codexErrorInfo` tag, so a rate-limit or auth error arriving on this
    // path (rather than as a failed `turn/completed`) misclassified as
    // `transient` instead of `limit`/`fatal`; (2) this notification can carry
    // `willRetry: true` — Codex is retrying the turn itself — in which case
    // ending the caller's stream here would tear down the transport mid
    // recovery. Only a non-retried error ends the turn.
    const params = rawParams as { error: TurnErrorShape; willRetry: boolean };
    if (params.willRetry) return;
    settle({ kind: 'error', classified: classifyTurnError(params.error) });
  });

  // A child that dies after `turn/start` resolved would otherwise leave
  // nothing to ever settle the queue — `queue.stream()` awaits a promise no
  // handler resolves, and the caller's `prompt()`/`for await` hangs forever.
  // `settle` is idempotent, so this only matters when the process closes
  // before any of the handlers above already ended the turn.
  t.onClose((reason) => {
    settle({
      kind: 'error',
      classified: classifyError({ provider: 'codex', info: null, cause: reason }),
    });
  });

  void (async () => {
    try {
      await t.request('initialize', {
        clientInfo: { name: '@galanov-and-co/llm', title: '@galanov-and-co/llm', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });

      const threadParams = buildThreadParams(args);
      let threadResponse: { thread: { id: string } } & Record<string, unknown>;
      if (args.resumeId) {
        // `ThreadResumeParams` (generated from codex-cli 0.153.4) has no
        // `dynamicTools` field — only `thread/start` does (runtime RFC §20's
        // premises-still-to-verify list; phase-2-llm-backends.md step 2.5
        // probe (d) settles whether a resumed thread keeps the tools from
        // its start or needs the §18 fallback). Strip it here rather than
        // send a field the protocol does not declare.
        const resumeParams: Record<string, unknown> = { ...threadParams };
        delete resumeParams['dynamicTools'];
        threadResponse = await t.request<{ thread: { id: string } } & Record<string, unknown>>(
          'thread/resume',
          { threadId: args.resumeId, ...resumeParams },
        );
      } else {
        threadResponse = await t.request<{ thread: { id: string } } & Record<string, unknown>>(
          'thread/start',
          threadParams,
        );
      }

      // `vendorInit` carries the raw `thread/start`/`thread/resume` response
      // — e.g. `instructionSources` (`ThreadStartResponse`/`ThreadResumeResponse`,
      // codex-cli 0.153.4), the structural signal probe (a) checks to confirm
      // a runtime session sees no repository adapter file, without asking the
      // model to quote anything (portfolio/rules/secrets.md: assert presence
      // or absence, never content).
      queue.push({
        kind: 'init',
        vendorSessionId: threadResponse.thread.id,
        vendorInit: threadResponse,
      });

      await t.request('turn/start', {
        threadId: threadResponse.thread.id,
        input: [{ type: 'text', text: args.input, text_elements: [] }],
      });
    } catch (error) {
      settle({ kind: 'error', classified: classifyError(error) });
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
  // `codexErrorInfo` is either a bare string tag (`'rateLimitExceeded'`,
  // `'unauthorized'`, ...) or an object-shaped variant carrying an upstream
  // HTTP status (`{ httpConnectionFailed: { httpStatusCode } }` and similar,
  // `CodexErrorInfo` generated from codex-cli 0.153.4) — passed through
  // as-is rather than flattened to `null`, so `classifyCodex` can still read
  // a 401 out of one (errors.ts).
  const info = (error.codexErrorInfo ?? null) as string | Record<string, unknown> | null;
  return classifyError({ provider: 'codex', info, cause: error });
}
