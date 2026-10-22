/**
 * The Claude backend: `query()` from `@anthropic-ai/claude-agent-sdk`.
 *
 * Contract: phase-2-llm-backends.md's design table and the runtime RFC §20
 * verified-premises table (Claude row). Option mapping, one line per design
 * bullet:
 *
 * - `options.model`, `options.effort` ← `args.model`, `args.effort` (the SDK's
 *   `effort` accepts the same five names this package uses, verified against
 *   `@anthropic-ai/claude-agent-sdk@0.3.272`'s `Options.effort: EffortLevel`).
 * - `options.mcpServers` ← `tooling.mcp` (stdio specs) plus an in-process
 *   `gco` server built from `tooling.tools` when any are handed.
 * - `options.allowedTools` ← `mcp__gco__<name>` for every handed tool and
 *   `mcp__<server>` for every server in `tooling.mcp`, so the SDK pre-allows
 *   everything the caller handed in — and only that — without a permission
 *   prompt no non-interactive caller could answer.
 * - `builtin: false` → `options.tools = []` (removes every built-in tool).
 * - `options.persistSession = false` in bare mode.
 * - Bare mode (`builtin: false`) additionally sets:
 *   - `options.settingSources = []` — contrary to this file's earlier
 *     assumption, the SDK's own doc comment for `Options.settingSources`
 *     says "When omitted, all sources are loaded (matches CLI defaults)";
 *     leaving it `undefined` was therefore loading user (`~/.claude/settings.json`),
 *     project (`.claude/settings.json`) and local settings, and the CLAUDE.md
 *     chain those sources enable ("Must include 'project' to load CLAUDE.md
 *     files"). `[]` is documented as "SDK isolation mode". Confirmed by the
 *     phase-2 probe: a bare-mode session quoted a CLAUDE.md from a directory
 *     above the probe's `cwd`.
 *   - `options.strictMcpConfig = true` — its doc comment: "Only use MCP
 *     servers passed via the `mcpServers` option ..., ignoring all other MCP
 *     configurations: project `.mcp.json`, user settings, plugins, and
 *     on-disk agent frontmatter". `settingSources` does not gate this path
 *     (it is called out as a *separate* set of sources in that same doc
 *     comment), which is why the phase-2 probe still saw ambient MCP
 *     servers (`gco-wiki-mcp`, `cloudflare-documentation`,
 *     `plugin:context7:context7`, `idea`, …) neither named in `tooling.mcp`
 *     nor built from `tooling.tools`.
 *   - `options.settings = { disableClaudeAiConnectors: true }` — the
 *     `Settings.disableClaudeAiConnectors` doc comment: "claude.ai MCP cloud
 *     connectors are not auto-fetched or connected" once this is true "in
 *     any settings source". `Options.settings` is documented as its own
 *     "flag settings" layer, "the highest priority among user-controlled
 *     settings" and independent of `settingSources` (`--settings` semantics),
 *     so it still applies with `settingSources: []`; without it, claude.ai
 *     connectors are auto-fetched by default regardless of `settingSources`,
 *     which is why the phase-2 probe saw them attached in bare mode.
 *   - `options.systemPrompt = { type: 'custom', prompt: BARE_SYSTEM_PROMPT }`
 *     — none of the above touches the system prompt: left unset, the SDK
 *     still renders the entire `claude_code` preset (`Options.systemPrompt`'s
 *     own doc comment documents that preset as the default), which is
 *     instruction text `builtin: false` promises not to inject. **A plain
 *     empty string does not fix this**: the installed SDK's own option
 *     normalisation (`node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs`,
 *     the function that destructures `systemPrompt` into its internal `p`)
 *     takes the branch `if (s === void 0) p = ""` for an omitted option and
 *     `else if (typeof s === "string") p = s` for a string — `undefined` and
 *     `''` both normalise to the identical `p = ""`, so setting `''` here is
 *     observationally a no-op against leaving the option unset. Only the
 *     `{ type: 'custom', prompt }` branch (`else if (s.type === "custom") p
 *     = s.prompt`) sets `p` to something else, so the replacement must be a
 *     non-empty custom prompt. Replaced outright rather than trimmed with
 *     `excludeDynamicSections` — that option only relocates the stripped
 *     text into the first user message, per its own doc comment, so it
 *     still reaches the model.
 * - `options.env` — spread `process.env` then the caller's `vendorOptions`,
 *   since the SDK replaces rather than merges (`Options.env` doc comment).
 * - `options.resume` ← `args.resumeId`.
 *
 * Issue encountered (recorded per the phase brief): the installed SDK's
 * `tool()` / `createSdkMcpServer({ tools })` helpers require each tool's
 * `inputSchema` to be a Zod raw shape (`AnyZodRawShape`), not the JSON
 * Schema this package's `Tool.inputSchema` already is (Phase 1's design:
 * "hand-written to exactly match the MCP SDK's own `Tool.inputSchema`
 * shape"). Passing a plain JSON Schema object where the SDK expects a Zod
 * shape would either fail at runtime (`zodToJsonSchema` is called on it,
 * confirmed by `grep zodToJsonSchema sdk.mjs`) or silently produce the wrong
 * wire shape. Bypassing `tool()`/`createSdkMcpServer` and building the
 * in-process server directly on `@modelcontextprotocol/sdk`'s low-level
 * `Server` (reached via `McpServer.server`, documented as "the underlying
 * Server instance, useful for advanced operations like ... setting custom
 * request handlers") avoids the Zod requirement entirely: `ListToolsRequest`
 * and `CallToolRequest` are answered by hand, passing `inputSchema` straight
 * through — no cast, no conversion — exactly the shape the wire protocol
 * wants (`ToolSchema.inputSchema` in `@modelcontextprotocol/sdk@1.30.0`).
 *
 * Documented residual: the installed SDK's own `package.json` declares
 * `peerDependencies` this package's `package.json` does not — `zod: ^4.0.0`
 * and `@anthropic-ai/sdk: >=0.93.0` (`@modelcontextprotocol/sdk` is already
 * covered, `^1.32.1` here against the SDK's `^1.29.0`). The workspace
 * currently resolves `zod@3.25.76`, outside that peer's range. Not declared
 * here rather than fixed, because the fix (bumping the workspace's `zod`
 * resolution to satisfy `^4`) is a cross-package change this phase's scope
 * does not cover and could affect other consumers of the same catalog
 * entry; and because this file never imports `zod` itself — the module doc
 * comment above is exactly why (bypassing `tool()`/`createSdkMcpServer`
 * avoids every zod-shaped code path). If a future change starts calling
 * into a zod-shaped SDK surface, resolve the peer range first.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { toClaude } from '../effort.js';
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

/**
 * The bare-mode system prompt (`buildOptions`'s `!builtin` branch): a
 * minimal, non-empty replacement for the `claude_code` preset. Its content
 * is deliberately inert — it tells the model nothing beyond what the handed
 * tools and the caller's own prompt already say — so bare mode still injects
 * no instruction text of substance, while sidestepping the SDK's `'' ===
 * undefined` normalisation (see `buildOptions`'s doc comment).
 */
const BARE_SYSTEM_PROMPT =
  'You are a tool-calling assistant. Use only the tools you were given and answer the user directly.';

/**
 * Claude's documented per-tool result ceiling, in characters
 * (`anthropic/maxResultSizeChars`; measurements.md §4 of the wiki retrieval
 * plan, "raisable per tool up to 500,000 characters"). `Tooling.maxResultTokens`
 * is spent in two units on this vendor — `maxResultSizeChars = tokens × 4` on
 * the tool, `MAX_MCP_OUTPUT_TOKENS = tokens` on the session — so a caller
 * asking for more than a quarter of this would silently exceed the ceiling in
 * the character-denominated half while the token-denominated half kept
 * agreeing. Refused by name instead: an unreachable cap that looks set is
 * worse than an error at the call that set it.
 */
const CLAUDE_MAX_RESULT_SIZE_CHARS = 500_000;
const CHARS_PER_TOKEN = 4;
export const CLAUDE_MAX_RESULT_TOKENS = CLAUDE_MAX_RESULT_SIZE_CHARS / CHARS_PER_TOKEN;

/**
 * Turn a token budget into Claude's per-tool `_meta` fragment
 * (`anthropic/maxResultSizeChars`) — the one place the four-characters-per-
 * token conversion and the 500,000-character bound above are spent into the
 * vendor's own wire shape (C7 of the wiki retrieval follow-up plan,
 * `devkit/planning/20260828-wiki-context-retrieval/retrieval-quality-follow-up.md`:
 * "the package exports one helper that turns a token count into the per-tool
 * `_meta` fragment, and the server calls it instead of restating the
 * conversion"). `buildToolServer` below and any external caller (the wiki
 * server's `server.ts`, C6) both go through this function rather than each
 * re-deriving `tokens * CHARS_PER_TOKEN`.
 *
 * **Throws, rather than clamps, above the bound** — the same choice
 * `buildOptions` already made for the same input (`tooling.maxResultTokens`):
 * a silently clamped value would set a cap lower than the one the caller
 * believes it asked for, and the caller would have no way to notice short of
 * measuring a truncated result. An error at the call that asked for too much
 * is the cheaper failure — named and immediate, not discovered later as a
 * spilled tool result.
 *
 * **Rejects a non-finite or negative `tokens`** (`NaN`, `Infinity`, `-1`, …)
 * with a `RangeError` — this function is public now (exported from the
 * package index), so a caller's own bad input can reach it directly, not
 * only `buildOptions`'s already-validated `tooling.maxResultTokens`. A
 * negative or non-finite value would otherwise reach `Math.ceil(tokens *
 * CHARS_PER_TOKEN)` and produce a nonsensical `_meta` fragment silently
 * (a negative or `NaN` `anthropic/maxResultSizeChars`) rather than fail at
 * the call that produced it.
 */
export function resultSizeMeta(tokens: number): { 'anthropic/maxResultSizeChars': number } {
  if (!Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      `resultSizeMeta(): tokens must be a finite, non-negative number, got ${tokens}`,
    );
  }
  if (tokens > CLAUDE_MAX_RESULT_TOKENS) {
    throw new Error(
      `resultSizeMeta(): ${tokens} tokens exceeds Claude's documented per-tool ceiling of ${CLAUDE_MAX_RESULT_SIZE_CHARS} characters (${CLAUDE_MAX_RESULT_TOKENS} tokens at ${CHARS_PER_TOKEN} characters per token)`,
    );
  }
  return { 'anthropic/maxResultSizeChars': Math.ceil(tokens * CHARS_PER_TOKEN) };
}

/**
 * The narrow slice of an `SDKMessage` this backend reads, named so field
 * access does not trip `noPropertyAccessFromIndexSignature` the way a bare
 * `Record<string, unknown>` would. Every field is optional because the real
 * union's members do not all carry all of them; unrecognised message shapes
 * fall through `mapMessage` without yielding an event, same as an
 * `SDKMessage` kind this package does not know about yet.
 *
 * The `system`/`init` fields below (`tools` through `permissionMode`) mirror
 * `SDKSystemMessage` (`@anthropic-ai/claude-agent-sdk/sdk.d.ts`, `subtype:
 * 'init'`) — carried through onto the `init` `TurnEvent`'s `vendorInit`
 * (`mapMessage`) as a structural signal a bare-mode probe can assert against
 * without asking the model anything (probe (a), `tests/probes.integration.test.ts`).
 */
export interface RawSdkMessage {
  type?: string;
  subtype?: string;
  session_id?: string;
  error?: string;
  message?: { content?: unknown };
  model?: string;
  /**
   * `SDKResultSuccess.total_cost_usd` / `SDKResultError.total_cost_usd`
   * (`@anthropic-ai/claude-agent-sdk/sdk.d.ts`) — a cumulative USD estimate
   * for this `query()` call, present on every terminal `result` message
   * (`gco-devkit#403`: `Usage.usd` was left unset because nothing read this
   * field). "An estimate, not a billing statement" per the SDK's own doc
   * comment; carried through verbatim, not recomputed.
   */
  total_cost_usd?: number;
  /**
   * `SDKResultSuccess.modelUsage` / `SDKResultError.modelUsage`
   * (`@anthropic-ai/claude-agent-sdk/sdk.d.ts`, ~line 5364): per-model token
   * totals for every model call made through the query pipeline — main loop,
   * Task subagents, sidechains, compaction. The SDK's own doc comment:
   * "Prefer modelUsage for token/cost accounting." Neither `result` subtype
   * carries a top-level `model` field at all — this and the `init` message's
   * `model` (below) are the only two places a model name exists on the wire.
   */
  modelUsage?: Record<string, unknown>;
  usage?: Record<string, number>;
  tools?: string[];
  mcp_servers?: { name: string; status: string }[];
  skills?: string[];
  plugins?: { name: string; path: string; version?: string }[];
  agents?: string[];
  cwd?: string;
  permissionMode?: string;
}

/**
 * Pick out the `SDKSystemMessage` fields this package treats as a structural
 * signal (RawSdkMessage's doc comment), dropping any that are absent on this
 * particular message rather than carrying them through as `undefined` —
 * keeps `vendorInit` absent entirely on a message that has none of them
 * (e.g. a hand-built test fixture), instead of an object full of
 * `undefined`s.
 */
function buildVendorInit(message: RawSdkMessage): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {};
  if (message.tools !== undefined) fields['tools'] = message.tools;
  if (message.mcp_servers !== undefined) fields['mcp_servers'] = message.mcp_servers;
  if (message.skills !== undefined) fields['skills'] = message.skills;
  if (message.plugins !== undefined) fields['plugins'] = message.plugins;
  if (message.agents !== undefined) fields['agents'] = message.agents;
  if (message.cwd !== undefined) fields['cwd'] = message.cwd;
  if (message.permissionMode !== undefined) fields['permissionMode'] = message.permissionMode;
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/** The subset of `@anthropic-ai/claude-agent-sdk` this backend calls — narrowed so it is easy to mock in tests. */
export interface ClaudeSdk {
  query(params: { prompt: string; options: Record<string, unknown> }): AsyncIterable<RawSdkMessage>;
}

/** Text content block, mirroring the MCP `CallToolResult.content` entry shape this package's `ToolResult` already matches. */
function toCallToolResult(result: ToolResult): {
  content: { type: string; [key: string]: unknown }[];
} {
  return typeof result === 'string' ? { content: [{ type: 'text', text: result }] } : result;
}

/**
 * Build the in-process `gco` MCP server from the caller's tools, using the
 * low-level `Server` (see the module doc comment) so `inputSchema` passes
 * through as JSON Schema with no Zod conversion.
 */
function buildToolServer(
  tools: Tool[],
  maxResultTokens: number | undefined,
): { type: 'sdk'; name: string; instance: McpServer } {
  const server = new McpServer({ name: 'gco', version: '0.1.0' }, { capabilities: { tools: {} } });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  // `resultSizeMeta` is the one place this conversion happens (its own doc
  // comment). Probe (b) measured this raise working in bare mode up to
  // 110,000 estimated tokens, against a default cap between 12,000 and
  // 15,000; it has to be declared in BOTH places — on the tool's listing
  // entry and on each result — because the SDK reads it from whichever it
  // has to hand.
  const sizeMeta = maxResultTokens === undefined ? {} : resultSizeMeta(maxResultTokens);

  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      // `alwaysLoad: true` on every handed tool (phase-2-llm-backends.md
      // step 2.1): the SDK defers a tool's schema behind tool search unless
      // `_meta['anthropic/alwaysLoad']` says otherwise (createSdkMcpServer's
      // own doc comment), and ask's fixed order needs every tool's schema
      // visible on turn one.
      _meta: { 'anthropic/alwaysLoad': true, ...sizeMeta },
    })),
  }));

  server.server.setRequestHandler(
    CallToolRequestSchema,
    async (request: { params: { name: string; arguments?: Record<string, unknown> } }) => {
      const tool = byName.get(request.params.name);
      if (!tool) {
        throw new Error(`gco tool server: unknown tool "${request.params.name}"`);
      }
      const result = await tool.handler(request.params.arguments ?? {});
      const callResult = toCallToolResult(result);
      return maxResultTokens === undefined ? callResult : { ...callResult, _meta: sizeMeta };
    },
  );

  return { type: 'sdk', name: 'gco', instance: server };
}

function buildMcpServers(
  mcp: McpServerSpec[] | undefined,
  tools: Tool[] | undefined,
  maxResultTokens: number | undefined,
): Record<string, unknown> {
  const servers: Record<string, unknown> = {};
  for (const spec of mcp ?? []) {
    servers[spec.name] = { command: spec.command, args: spec.args, env: spec.env };
  }
  if (tools && tools.length > 0) {
    servers['gco'] = buildToolServer(tools, maxResultTokens);
  }
  return servers;
}

/** Build the SDK `Options` object for one `prompt()` call. Exported for unit tests to assert the option mapping directly. */
export function buildOptions(args: PromptArgs): Record<string, unknown> {
  const tooling = args.tooling ?? {};
  const builtin = tooling.builtin ?? true;
  if (tooling.maxResultTokens !== undefined) {
    // Narrowed to the bound specifically, rather than a blind try/catch
    // around `resultSizeMeta` that relabelled *any* rejection as "exceeds the
    // ceiling" — `resultSizeMeta` also rejects a non-finite or negative
    // token count (its own doc comment) with a different, correct message,
    // and that one must not be mislabelled here.
    if (tooling.maxResultTokens > CLAUDE_MAX_RESULT_TOKENS) {
      throw new Error(
        `prompt(): tooling.maxResultTokens ${tooling.maxResultTokens} exceeds Claude's documented per-tool ceiling of ${CLAUDE_MAX_RESULT_SIZE_CHARS} characters (${CLAUDE_MAX_RESULT_TOKENS} tokens at ${CHARS_PER_TOKEN} characters per token); a higher value sets anthropic/maxResultSizeChars past a limit the vendor does not honour`,
      );
    }
    // Any other rejection (NaN, negative, ...) is `resultSizeMeta`'s own to
    // explain — called here, before any mcp server is built, so a caller
    // that set an invalid cap fails at `prompt()` rather than at the first
    // tool call, with `resultSizeMeta`'s own message surfacing unchanged.
    resultSizeMeta(tooling.maxResultTokens);
  }
  const mcpServers = buildMcpServers(tooling.mcp, tooling.tools, tooling.maxResultTokens);
  const vendorOptions =
    (args.vendorOptions?.['claude'] as Record<string, unknown> | undefined) ?? {};
  const vendorEnv = (args.vendorOptions?.['env'] as Record<string, string> | undefined) ?? {};
  // The per-tool `anthropic/maxResultSizeChars` set in `buildToolServer` is
  // one half of the raise; the session-wide variable is the other, and probe
  // (b) raised both together. It goes in before the caller's own `env` so an
  // explicit `MAX_MCP_OUTPUT_TOKENS` in `vendorOptions` still wins.
  const capEnv =
    tooling.maxResultTokens === undefined
      ? {}
      : { MAX_MCP_OUTPUT_TOKENS: String(tooling.maxResultTokens) };

  const options: Record<string, unknown> = {
    model: args.model,
    effort: toClaude(args.effort),
    // The SDK replaces the subprocess environment wholesale rather than
    // merging (Options.env's own doc comment), so PATH/HOME/credentials are
    // spread from process.env before the caller's own additions.
    env: { ...process.env, ...capEnv, ...vendorEnv },
  };

  if (Object.keys(mcpServers).length > 0) {
    options['mcpServers'] = mcpServers;
  }
  // Everything the caller handed in is pre-allowed, and nothing else is. An
  // in-process tool is named exactly (`mcp__gco__<name>`); a caller-supplied
  // stdio server gets the server-level spec `mcp__<server>`, because the
  // package cannot know that server's tool names without starting it — the
  // handshake that would tell us happens inside `query()`, after these
  // options are built. The spec form is the SDK's own: `Options.disallowed-
  // Tools` documents `mcp__server`, `mcp__server__*` and `mcp__*` as
  // "MCP server-level specs" naming "every tool from the named server", and
  // `allowedTools` is matched by the same matcher.
  //
  // Without this, a session handed a server through `tooling.mcp` and nothing
  // else gets NO grant at all, so its very first call stops at the permission
  // gate. There is no user to answer it — `prompt()` is non-interactive — so
  // the turn ends with the model explaining it lacked permission, which reads
  // like a model failure and is not one.
  const allowedTools = [
    ...(tooling.mcp ?? []).map((spec) => `mcp__${spec.name}`),
    ...(tooling.tools ?? []).map((tool) => `mcp__gco__${tool.name}`),
  ];
  if (allowedTools.length > 0) {
    options['allowedTools'] = allowedTools;
  }
  if (!builtin) {
    options['tools'] = [];
    options['persistSession'] = false;
    // See the module doc comment: these three close the ambient-config leak
    // that `tools: []` alone does not (it only removes built-in tools).
    options['settingSources'] = [];
    options['strictMcpConfig'] = true;
    options['settings'] = { disableClaudeAiConnectors: true };
    // `tools: []` only removes the *built-in* tools; it does nothing to
    // `systemPrompt`, which the SDK defaults to the entire `claude_code`
    // preset when the option is left unset (`Options.systemPrompt`'s own doc
    // comment: `{ type: 'preset', preset: 'claude_code' }`). That preset is
    // itself instruction text the adapter never passed — exactly what
    // `builtin: false` promises not to inject (RFC §18, §20) and what the
    // runtime RFC §32 Phase 0 check tests for. `excludeDynamicSections` does
    // not fix this: its own doc comment says the stripped content is
    // "re-injected as the first user message", so the text still reaches the
    // model, just relocated — not a removal. Replace the preset outright; a
    // caller that wants it back opts back in via `vendorOptions.claude.systemPrompt`
    // (spread last, below), the same escape hatch as everything else here.
    // Must be non-empty — see the module doc comment: `''` normalises to the
    // exact same `p = ""` the SDK produces when the option is left unset
    // entirely, so it would silently fail to replace the preset.
    options['systemPrompt'] = { type: 'custom', prompt: BARE_SYSTEM_PROMPT };
  }
  if (args.resumeId) {
    options['resume'] = args.resumeId;
  }

  return { ...options, ...vendorOptions };
}

interface ContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
}

function blockText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .filter(
        (block): block is ContentBlock =>
          typeof block === 'object' && block !== null && 'type' in block,
      )
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '');
    return parts.length > 0 ? parts.join('') : undefined;
  }
  return undefined;
}

/** Per-`run()` mutable state `mapMessage` threads across messages of the same turn sequence. */
export interface ClaudeMapState {
  toolNames: Map<string, string>;
  /** The last granular vendor error code seen on an assistant message (`SDKAssistantMessageError`), used when the terminal `result` message reports the turn failed. */
  lastErrorCode?: string;
  /**
   * The model name off the `system`/`init` message (`SDKSystemMessage.model`,
   * verified in `@anthropic-ai/claude-agent-sdk/sdk.d.ts`) — read here because
   * neither `result` subtype carries a top-level `model` field at all
   * (`gco-devkit#403`: "why the 2.13× has no money figure" traced
   * `Usage.model` back to `message.model ?? ''` on a message that never has
   * one). `init` normally arrives ahead of every other message of the turn
   * (`SDKSystemMessage`'s own doc comment), so it is set well before the
   * `result` message needs it. `resolveModel` below prefers the terminal
   * message's own `modelUsage` over this when it names exactly one model —
   * this field is the fallback, not the first choice.
   */
  model?: string;
}

/**
 * The model name to report on `Usage.model` for one finished turn.
 * `modelUsage`'s single key wins when the terminal `result` message names
 * exactly one — it identifies the model that actually answered, which can
 * differ from what `init` announced at session start after a refusal
 * fallback (the SDK's own doc comment on `modelUsage`: "Prefer modelUsage for
 * token/cost accounting"). Two or more keys (a Task subagent or sidechain
 * ran a different model this turn) or zero make `modelUsage` ambiguous or
 * empty, so `state.model` — the `init`-captured model — is the fallback.
 * Neither `result` subtype carries a top-level `model` field on the wire at
 * all (`RawSdkMessage.modelUsage`'s doc comment), so there is no third
 * source to read.
 */
function resolveModel(message: RawSdkMessage, state: ClaudeMapState): string {
  const modelUsageKeys = message.modelUsage ? Object.keys(message.modelUsage) : [];
  if (modelUsageKeys.length === 1) {
    return modelUsageKeys[0]!;
  }
  return state.model ?? '';
}

/**
 * Map one SDK `SDKMessage` onto zero or more `TurnEvent`s. `state` carries
 * the `tool_use_id → name` map (so a later `tool_result` block can name the
 * tool it answers, since the SDK's own content block carries only the id)
 * and the last granular error code seen, both mutated in place.
 */
export function* mapMessage(message: RawSdkMessage, state: ClaudeMapState): Generator<TurnEvent> {
  const type = message.type;

  if (type === 'system' && message.subtype === 'compact_boundary') {
    // `SDKCompactBoundaryMessage` (`@anthropic-ai/claude-agent-sdk`'s
    // `sdk.d.ts`, `subtype: 'compact_boundary'`) — the `compacted` event
    // `types.ts` declares. Unmapped, a consumer read an auto-compaction as
    // nothing at all: the transcript simply got shorter. The message's
    // `compact_metadata` (trigger, pre/post token counts) is deliberately not
    // carried through — `compacted` has no payload in this package's contract,
    // and the counts are already in the turn's usage.
    yield { kind: 'compacted' };
    return;
  }

  if (type === 'system' && message.subtype === 'init' && message.session_id) {
    if (message.model) state.model = message.model;
    const vendorInit = buildVendorInit(message);
    yield {
      kind: 'init',
      vendorSessionId: message.session_id,
      ...(vendorInit ? { vendorInit } : {}),
    };
    return;
  }

  if (type === 'assistant') {
    if (typeof message.error === 'string') {
      state.lastErrorCode = message.error;
    }
    const content = message.message?.content;
    const blocks = Array.isArray(content) ? (content as ContentBlock[]) : [];
    for (const block of blocks) {
      if (block.type === 'text' && block.text) {
        yield { kind: 'text', text: block.text };
      } else if (block.type === 'tool_use' && block.id && block.name) {
        state.toolNames.set(block.id, block.name);
        yield { kind: 'tool_call', name: block.name, args: block.input ?? {} };
      }
    }
    return;
  }

  if (type === 'user') {
    const content = message.message?.content;
    const blocks = Array.isArray(content) ? (content as ContentBlock[]) : [];
    for (const block of blocks) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        const name = state.toolNames.get(block.tool_use_id) ?? block.tool_use_id;
        const text = blockText(block.content) ?? '';
        yield { kind: 'tool_result', name, result: text };
      }
    }
    return;
  }

  if (type === 'result') {
    if (message.subtype === 'success') {
      const usage = message.usage ?? {};
      const normalisedUsage = normalise({
        provider: 'claude',
        model: resolveModel(message, state),
        input_tokens: usage['input_tokens'] ?? 0,
        cache_creation_input_tokens: usage['cache_creation_input_tokens'] ?? 0,
        cache_read_input_tokens: usage['cache_read_input_tokens'] ?? 0,
        output_tokens: usage['output_tokens'] ?? 0,
      });
      yield {
        kind: 'done',
        // The vendor's own numbers beside the normalised ones (`types.ts`) —
        // `normalise` is lossy by design, so a question about what a raw
        // field means cannot be answered from its result.
        ...(message.usage ? { vendorUsage: { ...message.usage } } : {}),
        usage:
          message.total_cost_usd === undefined
            ? normalisedUsage
            : { ...normalisedUsage, usd: message.total_cost_usd },
      };
      return;
    }
    yield { kind: 'error', classified: classifyResultError(message, state.lastErrorCode) };
    return;
  }
}

function classifyResultError(
  message: RawSdkMessage,
  lastErrorCode: string | undefined,
): ClassifiedError {
  // The granular vendor code (rate_limit, overloaded, authentication_failed,
  // ...) lives on the mid-stream assistant message (SDKAssistantMessageError)
  // — the terminal `result` message only carries a coarse subtype
  // (error_during_execution, error_max_turns, ...). Prefer the granular code
  // when the turn saw one.
  const code = lastErrorCode ?? message.subtype ?? 'unknown';
  return classifyError({ provider: 'claude', code, cause: message });
}

/** The default SDK binding, lazily imported so unit tests never need the real CLI on `PATH`. */
async function loadSdk(): Promise<ClaudeSdk> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  return sdk as unknown as ClaudeSdk;
}

/** Run one `prompt()` call against the Claude backend. `sdk` is injectable for unit tests. */
export async function* run(args: PromptArgs, sdk?: ClaudeSdk): AsyncGenerator<TurnEvent> {
  const client = sdk ?? (await loadSdk());
  const options = buildOptions(args);
  const state: ClaudeMapState = { toolNames: new Map() };

  for await (const message of client.query({ prompt: args.input, options })) {
    yield* mapMessage(message, state);
  }
}
