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
 * Config keys, and how each was verified. The `config` map is free-form
 * (`{ [key: string]: JsonValue }`), so the app-server accepts any spelling
 * silently — a key that does nothing looks exactly like a key that works.
 * The only local evidence that distinguishes them is the binary's own
 * `ConfigToml`/`RawMcpServerConfig` field lists, read out of codex-cli
 * 0.153.4 (`strings -a "$(readlink -f "$(which codex)")"`):
 *
 * - `sandbox`, `ephemeral`, `dynamicTools`, `approvalPolicy` — **verified**
 *   as named fields of `ThreadStartParams` in the generated protocol.
 * - `model_reasoning_effort`, `mcp_servers` — **verified** as `ConfigToml`
 *   fields.
 * - `project_doc_max_bytes` (and its neighbour
 *   `project_doc_fallback_filenames`) — **verified** as a `ConfigToml`
 *   field. The runtime RFC §20 names "the project-document size at zero so
 *   `AGENTS.md` is not read" as prose; this is the key that does it, and
 *   `buildThreadParams` now sets it on every thread. An earlier revision of
 *   this file could not find it and left it to the caller, which is why
 *   probe (a) recorded a non-empty `instructionSources` as a residual.
 * - `tool_output_token_limit` — **verified** as a top-level `ConfigToml`
 *   field, sitting immediately after the two `project_doc_*` keys in the
 *   same field list. What is **assumed**, not verified, is that it bounds an
 *   MCP tool's result the way `tooling.maxResultTokens` intends: probe (b)'s
 *   Codex default leg never truncated at any size probed, so no run has ever
 *   observed this setting change an outcome. The previous spelling here was
 *   a *server-level* `mcp_servers.<id>.output_token_limit`, which the field
 *   lists do not support at all: the binary's MCP-server config struct
 *   (`RawMcpServerConfig`) has no such field, and the only `output_token_limit`
 *   near it belongs to `McpServerToolConfig` — i.e. the per-*tool* form
 *   `mcp_servers.<id>.tools.<tool>.output_token_limit`, which this package
 *   cannot write because a handed server's tool names are not known until it
 *   starts. The top-level key is the one form this package can both confirm
 *   and set.
 * - `hooks off` — still **unverified**. No `hooks` key appears in the
 *   `ConfigToml` field list, so nothing is set for it; left to
 *   `vendorOptions.codex.config`. Probe (a) is the empirical check the
 *   runtime RFC §20 calls for ("a gap is a package change or a documented
 *   residual").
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
 * inspecting that traffic), which `run()` accepts for a server this call
 * handed over — and the result comes back intact. Both changes are therefore
 * one fix: `buildThreadParams` sends `'on-request'`, and `run()` answers
 * every approval-shaped request itself — handed MCP tools accepted, exec and
 * apply-patch declined — so nothing waits on a human and nothing escalates.
 * `tooling.tools`' `dynamicTools` route was never affected either way: it
 * arrives as `item/tool/call` and never passes through approval.
 *
 * Third issue: that acceptance used to turn on the `_meta` tag alone.
 * `_meta` is `JsonValue | null` on `McpServerElicitationRequestParams` and,
 * in several elicitation modes, mirrors the MCP server's own `_meta` — so
 * any server the session can reach may set it, including the account-level
 * app connectors probe (a) recorded as a Codex bare-mode residual, some of
 * them code execution. The same params carry a first-class `serverName:
 * string` the app-server fills in, so acceptance is gated on that instead:
 * only a server this very call handed over (`tooling.mcp`, or
 * `vendorOptions.codex.config.mcp_servers`) is accepted; every other
 * elicitation, tagged or not, is declined.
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
    servers[spec.name] = {
      command: spec.command,
      args: spec.args ?? [],
      env: spec.env ?? {},
    };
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
  const mcpServers = toMcpServersConfig(tooling.mcp);

  if (vendor['approvalPolicy'] === 'never') {
    // `vendorOptions` is a deliberate escape hatch and stays one for every
    // other key — but `approvalPolicy` stopped being a preference when this
    // package made the deny handlers its fence (see the comment below and
    // decisions.md D13). `'never'` is the one value that both defeats the
    // fence (the app-server stops asking the client at all, so nothing can be
    // declined) and, measured, breaks `tooling.mcp` outright. Refused by name
    // rather than silently honoured.
    throw new Error(
      "prompt(): vendorOptions.codex.approvalPolicy: 'never' is refused — the app-server then answers approvals itself instead of asking this package, which both removes the programmatic deny of exec/apply-patch and (measured on codex-cli 0.153.4) fails every tooling.mcp tool call. Omit it to keep 'on-request'.",
    );
  }

  const config: Record<string, unknown> = {
    model_reasoning_effort: toCodex(args.effort),
    // Runtime RFC §20's "the project-document size at zero so `AGENTS.md` is
    // not read", as the `ConfigToml` key that actually does it (module doc
    // comment). Set on every thread, bare or not: §20 is explicit that a
    // session configured by the call ignores the repository's adapter files
    // whatever its toolset. `vendorConfig` below can still put it back.
    project_doc_max_bytes: 0,
    ...(mcpServers ? { mcp_servers: mcpServers } : {}),
    // The one `output_token_limit` spelling the binary's own field list
    // confirms this package can write (module doc comment). Codex truncated
    // nothing at any size probe (b) tried, so this raise has never been
    // observed to change an outcome — it is set for symmetry with Claude,
    // where the equivalent decides whether the result arrives at all.
    ...(tooling.maxResultTokens === undefined
      ? {}
      : { tool_output_token_limit: tooling.maxResultTokens }),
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

/**
 * Every member of the app-server protocol's `ServerRequest` union, generated
 * from the installed binary with `codex app-server generate-ts --out <dir>
 * --experimental` (codex-cli 0.153.4) — local codegen, no vendor call.
 *
 * `run()` registers a handler for each, and `tests/backends/codex.unit.test.ts`
 * asserts that in both directions. An unhandled member would otherwise be
 * answered by `transport.ts`'s generic `-32601`, a protocol-level error the
 * app-server is not guaranteed to treat as "carry on" rather than "abort the
 * turn". Regenerate this list whenever the pinned binary moves: a new member
 * then fails that test instead of a live turn.
 */
export const SERVER_REQUEST_METHODS = [
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/tool/requestUserInput',
  'mcpServer/elicitation/request',
  'item/permissions/requestApproval',
  'item/tool/call',
  'account/chatgptAuthTokens/refresh',
  'attestation/generate',
  'currentTime/read',
  'applyPatchApproval',
  'execCommandApproval',
] as const;

/** The rejection text every programmatic denial carries, so a turn's transcript says why. */
const AUTO_DENIED =
  'auto-denied: this session answers approvals programmatically and grants no escalation';

/**
 * The JSON-RPC error code this package answers a server request it cannot
 * truthfully fulfil with (`account/chatgptAuthTokens/refresh`,
 * `attestation/generate`). Deliberately not `-32601`: "no handler for this
 * method" is what the transport says when nobody is listening at all, and
 * says nothing about why. This is in the implementation-defined server-error
 * range, paired with a message naming the reason.
 */
const NOT_THIS_CLIENTS_CREDENTIAL = -32003;

interface DynamicToolCallParams {
  threadId: string;
  turnId: string;
  callId: string;
  namespace: string | null;
  tool: string;
  arguments: unknown;
}

/** `McpServerElicitationRequestParams` (codex-cli 0.153.4), narrowed to the two fields this package reads. */
interface ElicitationParams {
  serverName?: string;
  _meta?: { codex_approval_kind?: string } | null;
}

/** `ToolRequestUserInputParams` (codex-cli 0.153.4), narrowed to the questions this package surfaces. */
interface UserInputParams {
  questions?: { id: string; question: string }[];
}

/**
 * The MCP servers *this call* handed to the thread — `tooling.mcp` plus
 * anything a caller added through `vendorOptions.codex.config.mcp_servers`.
 * Read off the config `buildThreadParams` produced so both routes share one
 * source of truth, and so a server the session merely happens to hold (the
 * account-level app connectors probe (a) recorded) is never in the set.
 */
function handedMcpServerNames(params: Record<string, unknown>): Set<string> {
  const config = params['config'] as Record<string, unknown> | undefined;
  const servers = config?.['mcp_servers'];
  if (typeof servers !== 'object' || servers === null) return new Set();
  return new Set(Object.keys(servers));
}

/**
 * The name to report for a completed `ThreadItem` that represents a tool the
 * *vendor* ran — Codex's built-in toolset, which never passes through
 * `item/tool/call`. Without this the package dropped every one of them
 * silently: a caller (and probe (b)/(c)'s "no tool but `blob` was called"
 * guard) saw a shell reopening a spilled result as nothing at all.
 * `dynamicToolCall` is deliberately absent — that one is this package's own
 * route and is already reported from the `item/tool/call` handler, so mapping
 * the completed item too would double it.
 */
function builtInToolName(item: ThreadItemLike): string | undefined {
  switch (item.type) {
    case 'mcpToolCall':
      // An external MCP server's call: report the bare tool name, the same
      // string `tooling.mcp` callers and the probes already match on.
      return item.tool;
    case 'functionCallOutput':
      return item.name;
    case 'commandExecution':
    case 'fileChange':
    case 'webSearch':
    case 'imageGeneration':
    case 'imageView':
    case 'sleep':
    case 'subAgentActivity':
    case 'collabAgentToolCall':
      // No finer name on the wire than the item type itself.
      return item.type;
    default:
      return undefined;
  }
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

/** The slice of `ThreadItem` (codex-cli 0.153.4) this backend reads off an `item/completed` notification. */
interface ThreadItemLike {
  type: string;
  text?: string;
  /** `mcpToolCall`. */
  tool?: string;
  /** `functionCallOutput`. */
  name?: string;
  /** `mcpToolCall`; `JsonValue`, so only used when it is an object. */
  arguments?: unknown;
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
  // Built before anything is spawned: `buildThreadParams` rejects a caller
  // error (`approvalPolicy: 'never'`), and doing that after constructing the
  // transport would leak the child process this function would never reach
  // the `finally` to close.
  const threadParams = buildThreadParams(args);
  const handedServers = handedMcpServerNames(threadParams);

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
  // Codex's equivalent of Claude's `init`-carried model name
  // (`backends/claude.ts`'s `ClaudeMapState.model`, gco-devkit#403):
  // `ThreadStartResponse`/`ThreadResumeResponse.model` (module doc comment's
  // protocol table; verified against codex-cli 0.153.4's generated types) is
  // the app-server's own resolved model, confirmed after `thread/start` —
  // not merely an echo of `args.model`, the caller's request. Falls back to
  // `args.model` only if the turn ends before that response ever arrives
  // (e.g. `thread/start` itself fails).
  let resolvedModel = args.model;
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
  // "abort the turn", so each gets its own well-formed answer — every member
  // of `SERVER_REQUEST_METHODS`, asserted in both directions by the unit
  // tests. Only `item/tool/requestUserInput` reaches `queue`; a denial is not
  // a turn event.
  const requestHandlers: Record<
    (typeof SERVER_REQUEST_METHODS)[number],
    (params: unknown, id: number | string) => void
  > = {
    'item/commandExecution/requestApproval': (_params, id) => {
      t.respond(id, { decision: 'decline' });
    },

    'item/fileChange/requestApproval': (_params, id) => {
      t.respond(id, { decision: 'decline' });
    },

    applyPatchApproval: (_params, id) => {
      t.respond(id, { decision: { denied: { rejection: AUTO_DENIED } } });
    },

    execCommandApproval: (_params, id) => {
      t.respond(id, { decision: { denied: { rejection: AUTO_DENIED } } });
    },

    // The modern, and broadest, escalation the protocol can ask for:
    // `PermissionsRequestApprovalResponse` grants a `GrantedPermissionProfile`
    // — network egress and filesystem read/write — at `turn` or `session`
    // scope. Both members of `GrantedPermissionProfile` are optional, so `{}`
    // would already be an empty grant; they are spelled out explicitly
    // instead, and at the narrower of the two scopes, so the denial is
    // legible on the wire rather than inferred from an absence.
    // `strictAutoReview` is left unset: it only asks the app-server to route
    // *more* commands through the approval path this handler already denies.
    'item/permissions/requestApproval': (_params, id) => {
      t.respond(id, {
        permissions: { network: { enabled: false }, fileSystem: { read: [], write: [] } },
        scope: 'turn',
      });
    },

    // Neither of these can be answered truthfully: this package manages no
    // ChatGPT credential (the spawned binary reads its own login directory)
    // and declares `requestAttestation: false` at `initialize`, so it should
    // never be asked for one. A specific error naming that is still better
    // than the transport's generic "no handler" — and far better than
    // silence, which on the refresh path can strand a long turn at the moment
    // its token expires.
    'account/chatgptAuthTokens/refresh': (_params, id) => {
      t.respondError(id, {
        code: NOT_THIS_CLIENTS_CREDENTIAL,
        message:
          '@galanov-and-co/llm manages no ChatGPT credential: refresh from the login directory this app-server was spawned with (CODEX_HOME)',
      });
    },

    'attestation/generate': (_params, id) => {
      t.respondError(id, {
        code: NOT_THIS_CLIENTS_CREDENTIAL,
        message:
          '@galanov-and-co/llm declares capabilities.requestAttestation: false and can generate no attestation token',
      });
    },

    // The one request with a real, harmless answer.
    'currentTime/read': (_params, id) => {
      t.respond(id, { currentTimeAt: Math.floor(Date.now() / 1000) });
    },

    'item/tool/requestUserInput': (rawParams, id) => {
      // No structured "decline" exists for this method — an empty answer map
      // is the closest analogue (Params/Response generated from codex-cli
      // 0.153.4's app-server protocol). Surface the questions first, so the
      // `question` event `types.ts` declares is actually emitted and a caller
      // can see what the turn asked before this package answered nothing.
      const params = rawParams as UserInputParams;
      const text = (params.questions ?? []).map((q) => q.question).join('\n');
      if (text) queue.push({ kind: 'question', text });
      t.respond(id, { answers: {} });
    },

    'mcpServer/elicitation/request': (rawParams, id) => {
      // Codex overloads this generic MCP-elicitation RPC for a second,
      // undocumented purpose: gating an *external* MCP server's tool call
      // behind approval (as opposed to a `dynamicTools` call, which arrives
      // as `item/tool/call` and is answered by this package directly, never
      // going through this gate at all). Found empirically by logging the
      // app-server's raw JSON-RPC traffic against a real `mcp_servers`
      // config: the request carries `_meta: { codex_approval_kind:
      // 'mcp_tool_call', ... }`, absent from the generated protocol types.
      // It arrives only under `approvalPolicy: 'on-request'` (see
      // `buildThreadParams` for the measurement).
      //
      // That tag alone is not authorisation: `_meta` is `JsonValue | null`
      // and mirrors the MCP server's own `_meta` in several modes, so any
      // server the session holds can set it — including the account-level app
      // connectors probe (a) recorded, some of them code execution. The
      // generated params also carry `serverName`, which the app-server fills
      // in, so acceptance is gated on that: a server *this call* handed over
      // is accepted immediately (runtime RFC §20: "nothing may wait on an
      // interactive approval"), everything else is declined.
      const params = rawParams as ElicitationParams;
      const isToolCallGate = params._meta?.codex_approval_kind === 'mcp_tool_call';
      const isHanded = params.serverName !== undefined && handedServers.has(params.serverName);
      if (isToolCallGate && isHanded) {
        t.respond(id, { action: 'accept', content: null, _meta: null });
        return;
      }
      // Either a genuine MCP elicitation (a tool asking the model/user a
      // follow-up question mid-call — no human to ask), or an approval for a
      // server this package never handed over.
      t.respond(id, { action: 'decline', content: null, _meta: null });
    },

    'item/tool/call': (rawParams, id) => {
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
    },
  };

  for (const method of SERVER_REQUEST_METHODS) {
    t.onRequest(method, requestHandlers[method]);
  }

  t.onNotification('item/completed', (rawParams) => {
    const params = rawParams as { item: ThreadItemLike };
    const item = params.item;
    if (item.type === 'agentMessage') {
      if (item.text) queue.push({ kind: 'text', text: item.text });
      return;
    }
    if (item.type === 'contextCompaction') {
      // The `compacted` event `types.ts` declares. A consumer that saw
      // nothing here read a compaction as a gap in the transcript.
      queue.push({ kind: 'compacted' });
      return;
    }
    const name = builtInToolName(item);
    if (name !== undefined) {
      const args = item.arguments;
      queue.push({
        kind: 'tool_call',
        name,
        args: typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {},
      });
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
      // The raw breakdown beside the normalised one (`types.ts`): `normalise`
      // folds cache writes into `input` and subtracts cache reads, so the
      // vendor's own fields are not recoverable from its result — and probe
      // (a)'s question ("does `inputTokens` already include
      // `cacheWriteInputTokens`?") is a question about exactly those fields.
      ...(latestUsage ? { vendorUsage: { ...latestUsage } } : {}),
      usage: normalise({
        provider: 'codex',
        model: resolvedModel,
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
      // Same response also carries `model: string` — the app-server's own
      // resolved model, read here for `usage.model` on the eventual `done`
      // event (see `resolvedModel`'s declaration above).
      if (typeof threadResponse['model'] === 'string') {
        resolvedModel = threadResponse['model'];
      }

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
