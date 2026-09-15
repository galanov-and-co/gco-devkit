/**
 * Public types for @galanov-and-co/llm.
 *
 * Contract: runtime RFC §20 (portfolio/planning/20260823-agent-runtime/rfc.md),
 * refined by phase-1-llm-foundation.md — module layout, field names and the
 * `{ kind: 'transient' | 'limit' | 'fatal' }` shape for `ClassifiedError`
 * (the RFC's own §20 prose still says `rate_limited(until?) | auth | other`;
 * this package and decisions.md D5/D6 correct it, and the RFC catches up in
 * a later revision — see plan.md Phase 2 step 2.6).
 */

/** The two vendors this package speaks to. A third vendor is one new value here (principle 8, RFC §1). */
export type Provider = 'claude' | 'codex';

/**
 * The one reasoning-effort scale both vendors accept, five names.
 * `effort.ts` maps each name onto every vendor's own option; the routing
 * table (`routing.ts`) does not use `xhigh` today, but every name still maps.
 */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * The runtime RFC §16 category table's rows, verbatim. A category with no
 * row is refused by `models()` — the table is total, never open-ended.
 */
export type Category =
  | 'orchestration'
  | 'planning'
  | 'implementation'
  | 'review'
  | 'max-intelligence'
  | 'high-intelligence'
  | 'medium-intelligence'
  | 'basic-intelligence'
  | 'retrieval';

/**
 * A JSON Schema object, hand-written to exactly match the MCP SDK's own
 * `Tool.inputSchema` shape (`@modelcontextprotocol/sdk@1.30.0`) so a
 * caller's zod-derived schema (e.g. the wiki server's) passes straight
 * through, with no cast, in Phase 2's tool translation.
 */
export interface JsonSchema {
  type: 'object';
  properties?: Record<string, object>;
  required?: string[];
  [key: string]: unknown;
}

/** What a tool handler may return: plain text, or an MCP-style content block. */
export type ToolResult = string | { content: { type: string; [key: string]: unknown }[] };

/**
 * A caller-supplied function handed to the model as a callable tool.
 * `prompt.ts` (Phase 2) translates one `Tool` into both vendors' native
 * shapes — an in-process MCP server on Claude, `dynamicTools` on Codex.
 */
export interface Tool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  handler: (args: Record<string, unknown>) => ToolResult | Promise<ToolResult>;
}

/**
 * An external MCP server the session should also see, beside `tools`.
 * Stdio-shaped because both vendors' own MCP configuration is stdio-based
 * (Claude's `mcpServers`, Codex's per-thread MCP server config).
 */
export interface McpServerSpec {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/**
 * What a session may use beyond the model itself.
 * `builtin` defaults to `true` (the vendor's own agent loop and toolset);
 * `builtin: false` is bare mode (RFC §19, §20) — no built-in tools, hooks,
 * project settings, MCP servers or session file beyond what `tools`/`mcp`
 * name, and `resumeId` is rejected alongside it.
 */
export interface Tooling {
  builtin?: boolean;
  mcp?: McpServerSpec[];
  tools?: Tool[];
  /**
   * Raise the vendor's per-result cap for this call, in tokens. Left unset,
   * each vendor's default applies — measured at roughly 12,000–15,000
   * estimated tokens for a Claude in-process tool, and no observed limit on
   * Codex (decisions.md D5 of the wiki retrieval plan). A caller that hands a
   * tool which can legitimately return more than that — a whole-document
   * `read`, say — must set this, or the result is silently spilled to a file
   * on Claude and the model never sees it.
   *
   * Claude: sets `MAX_MCP_OUTPUT_TOKENS` on the spawned session and
   * `anthropic/maxResultSizeChars` (four characters per token) on every
   * handed tool. **Bounded at 125,000** — Claude's documented per-tool
   * ceiling is 500,000 characters, and this value is spent in characters on
   * the tool, so anything above a quarter of that would set a size the vendor
   * does not honour while the token-denominated half of the raise went on
   * agreeing. A higher value is refused with an error naming the ceiling
   * rather than silently exceeded (`backends/claude.ts`).
   *
   * Codex: sets the thread config's top-level `tool_output_token_limit`, the
   * one spelling of that limit the installed binary's own config field list
   * confirms this package can write (`backends/codex.ts`'s module doc
   * comment). No bound: no Codex ceiling is documented, and probe (b) found
   * no truncation at any size it tried. It does not reach Codex's
   * `dynamicTools` route, which exposes no such key — and needs none at the
   * sizes probed.
   */
  maxResultTokens?: number;
}

/**
 * Vendor-neutral, normalised usage for one prompt. `input` means **uncached**
 * input tokens, cache **writes** included — cache **reads** are `cached`,
 * kept apart, on both vendors (`usage.ts`).
 */
export interface Usage {
  input: number;
  cached: number;
  output: number;
  model: string;
  usd?: number;
}

/** The arguments to `prompt()` (RFC §20). No caller ever names a vendor flag beyond `provider`/`vendorOptions`. */
export interface PromptArgs {
  provider: Provider;
  model: string;
  effort: Effort;
  input: string;
  tooling?: Tooling;
  resumeId?: string;
  vendorOptions?: Record<string, unknown>;
}

/**
 * One event in a `prompt()` stream. `init` carries the vendor's own session
 * id (stored as `vendor_session_id`, RFC §20); the stream always ends in
 * `done` (with usage) or `error` (with the classification below).
 */
export type TurnEvent =
  | {
      kind: 'init';
      vendorSessionId: string;
      /**
       * The vendor's raw session-start response, when the backend has one to
       * offer beyond the id: on Codex, `ThreadStartResponse`/
       * `ThreadResumeResponse` (codex-cli 0.153.4), whose
       * `instructionSources` is the structural signal a bare-mode probe
       * checks instead of asking the model to quote anything; on Claude, the
       * subset of `SDKSystemMessage` (`tools`, `mcp_servers`, `skills`,
       * `plugins`, `agents`, `cwd`, `permissionMode`) that message actually
       * carried. Diagnostic only, not part of this package's stable
       * contract — shape and presence track each vendor's own session-start
       * payload and may change under this package without a semver-major
       * (README).
       */
      vendorInit?: Record<string, unknown>;
    }
  | { kind: 'text'; text: string }
  | { kind: 'tool_call'; name: string; args: Record<string, unknown> }
  | { kind: 'tool_result'; name: string; result: string }
  /**
   * A mid-turn question from the session. **Codex only today**: the app-server's
   * `item/tool/requestUserInput`, which this package then answers with an
   * empty map — nothing ever waits on a human (RFC §20). Claude's equivalent
   * is a *control request* (`subtype: 'elicitation'`), answered through a
   * callback rather than appearing in the message stream `query()` yields,
   * and this package wires up no such callback; the kind is kept in the union
   * because the runtime's driver maps it to `needs_human` (RFC §24) and one
   * vendor already produces it, so removing it would make adding it back a
   * breaking change (README's event-stream table records this).
   */
  | { kind: 'question'; text: string }
  /** The session compacted its own context: Claude's `compact_boundary` message, Codex's `contextCompaction` item. No payload — the token counts are already in the turn's usage. */
  | { kind: 'compacted' }
  | {
      kind: 'done';
      usage: Usage;
      /**
       * The vendor's own, un-normalised usage payload for this turn — Codex's
       * `TokenUsageBreakdown` off `thread/tokenUsage/updated`, Claude's
       * `usage` block off the terminal `result` message. Diagnostic only, on
       * the same footing as `init`'s `vendorInit`: not part of this package's
       * stable contract, and its shape tracks each vendor's own payload.
       *
       * It exists because `normalise()` is lossy by design — `input` folds
       * cache writes in and subtracts cache reads — so a question about what
       * a vendor's raw fields mean (whether Codex's `inputTokens` already
       * includes `cacheWriteInputTokens`, say) cannot be answered from
       * `usage` alone. A probe needs the numbers the vendor actually sent.
       */
      vendorUsage?: Record<string, unknown>;
    }
  | { kind: 'error'; classified: ClassifiedError };

/**
 * `classifyError`'s result. `transient` is retried by the caller (up to two
 * more times, RFC §20); `limit` cools the account, with `until` when the
 * vendor states a reset time; `fatal` is written at once — no retry.
 */
export interface ClassifiedError {
  kind: 'transient' | 'limit' | 'fatal';
  until?: Date;
  cause: unknown;
}
