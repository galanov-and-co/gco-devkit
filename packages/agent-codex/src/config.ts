// The thread configuration for one Codex session (RFC §9, D10, D11): the native lockdown at every level, the shell and
// sandbox per built-in level, our tools as `dynamicTools`, and which MCP servers the thread loads and may call.
// No `ephemeral`: every rollout is kept for the run's life, so a retry or a wake can resume it (D16, D29).
import type { JsonSchema, McpServer, SessionSpec } from '@galanov-and-co/agent/harness';

/** Our short system prompt for a session with no built-in tools; Claude's `prompt.md` holds the same text. */
export const PROMPT =
  'You are a tool-calling assistant. Use only the tools you were given and answer the user directly.';

/** True when the session has no built-in tools: `tooling: 'none'`, or no `builtin` entry (D10). */
const bare = (spec: SessionSpec): boolean => spec.builtin === null;

function mcpConfig(server: McpServer): Record<string, unknown> {
  if ('url' in server)
    return { url: server.url, ...(server.headers ? { http_headers: { ...server.headers } } : {}) };
  return {
    command: server.command,
    ...(server.args ? { args: [...server.args] } : {}),
    ...(server.env ? { env: { ...server.env } } : {}),
  };
}

/** The names of the MCP servers `config/read` reported for the session's cwd: user and project layers (D11). */
export function inheritedServers(answer: unknown): string[] {
  const servers = (answer as { config?: { mcp_servers?: unknown } } | undefined)?.config
    ?.mcp_servers;
  if (typeof servers !== 'object' || servers === null) return [];
  return Object.keys(servers);
}

/**
 * The servers whose MCP tool calls the session may make (RFC §7.2, D11): none below `full`; at `full` the agent's
 * `mcp` servers, plus the inherited ones when `workspace: true`.
 */
export function enabledServers(spec: SessionSpec, inherited: readonly string[]): Set<string> {
  if (spec.tooling !== 'full') return new Set();
  return new Set([...Object.keys(spec.mcp), ...(spec.workspace ? inherited : [])]);
}

function config(spec: SessionSpec, inherited: readonly string[]): Record<string, unknown> {
  const servers: Record<string, unknown> = {
    // `mcp_servers` merges with the user's and project's; only `enabled: false` by name removes one (D11).
    ...(spec.workspace
      ? {}
      : Object.fromEntries(inherited.map((name) => [name, { enabled: false }]))),
    ...(spec.tooling === 'full'
      ? Object.fromEntries(
          Object.entries(spec.mcp).map(([name, server]) => [name, mcpConfig(server)]),
        )
      : {}),
  };
  return {
    agents: { enabled: false },
    features: {
      multi_agent: false,
      goals: false,
      image_generation: false,
      plugins: false,
      computer_use: false,
      browser_use: false,
      tool_suggest: false,
      apps: false,
      // This table replaces the process's `-c features.*` pairs for the thread, so the snapshot is refused here (D29).
      shell_snapshot: false,
      shell_tool: !bare(spec),
      // Codex 0.169.0 offers `view_image` with no environment too; this keeps it off where no built-in is given (D10).
      ...(bare(spec) ? { view_image: false } : {}),
      ...(spec.workspace ? {} : { hooks: false }),
    },
    web_search: 'disabled',
    tools: { experimental_request_user_input: { enabled: false } },
    ...(spec.workspace ? {} : { project_doc_max_bytes: 0 }),
    ...(Object.keys(servers).length > 0 ? { mcp_servers: servers } : {}),
  };
}

/** Where the thread runs: the session's `cwd`, and the servers `config/read` reported for it (D11). */
export interface ThreadContext {
  readonly inherited: readonly string[];
  readonly cwd: string;
}

/** What `thread/start` and `thread/resume` share. */
function common(spec: SessionSpec, { inherited, cwd }: ThreadContext): Record<string, unknown> {
  return {
    model: spec.model,
    cwd,
    approvalPolicy: 'on-request',
    sandbox: spec.builtin === 'all' ? 'workspace-write' : 'read-only',
    allowProviderModelFallback: false,
    ...(bare(spec) ? { baseInstructions: PROMPT } : {}),
    config: config(spec, inherited),
  };
}

/**
 * `thread/start`'s params: the shared ones, our tools, and at none no environment (D11). With no environment, the
 * `apply_patch` Codex 0.169.0 still offers there is refused when called: no file is written (D10).
 */
export function startParams(spec: SessionSpec, context: ThreadContext): Record<string, unknown> {
  const { config: threadConfig, ...rest } = common(spec, context);
  return {
    ...rest,
    dynamicTools: spec.tools.specs.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input,
      deferLoading: false,
    })),
    ...(bare(spec) ? { environments: [] } : {}),
    config: threadConfig,
  };
}

/**
 * `thread/resume`'s params: the shared ones on the session's thread. The thread keeps the tools it started with, and
 * `ThreadResumeParams` takes neither `dynamicTools` nor `environments` (V `proto/v2/ThreadResumeParams.ts`).
 */
export function resumeParams(
  spec: SessionSpec,
  context: ThreadContext,
  threadId: string,
): Record<string, unknown> {
  return { threadId, ...common(spec, context) };
}

/**
 * What every `turn/start` carries beyond its input: the effort (`ThreadStartParams` has none), the output schema of a
 * session with `output`, which constrains only that turn's final message (D12), and at none no environment, since a
 * resumed thread cannot be given one at `thread/resume`.
 */
export function turnParams(spec: SessionSpec): {
  effort?: string;
  outputSchema?: JsonSchema;
  environments?: [];
} {
  return {
    ...(spec.effort === undefined ? {} : { effort: spec.effort }),
    ...(spec.output === undefined ? {} : { outputSchema: spec.output }),
    ...(bare(spec) ? { environments: [] } : {}),
  };
}
