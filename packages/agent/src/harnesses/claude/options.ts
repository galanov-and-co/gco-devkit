// The SDK options for one Claude session (RFC §9, D10, D11, D15): the tools per level, what the session may call
// without a prompt, the system prompt, which settings and MCP servers it inherits, and its child environment.
import type {
  CanUseTool,
  McpSdkServerConfigWithInstance,
  McpServerConfig,
  Options,
} from '@anthropic-ai/claude-agent-sdk';
import { readFileSync } from 'node:fs';

import type { McpServer, SessionSpec } from '../../contracts.js';
import { childEnv, pick } from '../child-env.js';
import { claude } from './harness.js';

/** Our short system prompt, for a session with no built-in tools (`prompt.md`, shipped beside the build). */
export const PROMPT = readFileSync(new URL('./prompt.md', import.meta.url), 'utf8').trim();

/** Our tools' server name: each tool is `mcp__gco__<name>` to the model. */
export const TOOL_SERVER = 'gco';

/**
 * Variables the adapter sets for the CLI. No vendor work outlives its turn (D29, 2026-10-04): at 0.3.283 this variable
 * drops `run_in_background` from the Bash and Agent tool schemas and runs every subagent in the foreground (the bundled
 * CLI 2.1.283's `Sl()`; `sdk.d.ts` l.3222). It goes in the child env and in the flag layer's `settings.env`, since the
 * CLI applies user, project and local settings' `env` over the child env, in the order user, project, local, flag,
 * policy. Managed (policy) settings still win over the flag layer: accepted (D29), the machine's administrator decides
 * there. A process a command detaches itself (`nohup … &`, `setsid`) is out of reach (Claude's `knownGaps`).
 */
export const FIXED_ENV = { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } as const;

/** The MCP server sources the CLI 2.1.283 stamps for configured servers from user, project and local settings. */
const SETTINGS_SOURCES: readonly string[] = ['user', 'project', 'local'];

export interface OptionsInput {
  readonly spec: SessionSpec;
  /** The in-process server answering our tools. */
  readonly toolServer: McpSdkServerConfigWithInstance;
  readonly abortController: AbortController;
  /** The host's environment, of which only the allowlist passes (D15). */
  readonly env: Readonly<Record<string, string | undefined>>;
}

function mcpConfig(server: McpServer): McpServerConfig {
  if ('url' in server)
    return {
      type: 'http',
      url: server.url,
      ...(server.headers ? { headers: { ...server.headers } } : {}),
    };
  return {
    type: 'stdio',
    command: server.command,
    ...(server.args ? { args: [...server.args] } : {}),
    ...(server.env ? { env: { ...server.env } } : {}),
  };
}

/** Whether the session takes the user's and project's settings and servers: `full` with `workspace` (RFC §7.2). */
export const inheritsWorkspace = (spec: SessionSpec): boolean =>
  spec.tooling === 'full' && spec.workspace;

/**
 * At `workspace`, a tool no rule allows asks here (D11; D29, Phase 3 review). Allowed: a server from user, project or
 * local settings, and the agent's own `agent.mcp` servers, which the CLI stamps `dynamic` (live probe, 2026-10-04).
 * Denied: every other source the CLI 2.1.283 stamps (`sdk.d.ts` l.231-244; the CLI's `sU()`: `sdk`, `plugin`, or the
 * scope `claudeai`, `managed`, `enterprise`, `agent`, or a `dynamic` server that is not the agent's), and a tool of no
 * MCP server. Our `gco` tools are allowed by `allowedTools` and never ask. A denied MCP tool still runs, never asking
 * here, when an allow rule admits it (user or local settings, or project settings once the user has trusted the cwd
 * or its git root in the CLI's global `.claude.json`), or when a `PreToolUse` hook in user, project or local settings
 * answers allow, trusted or not. A project `permissions.defaultMode: "bypassPermissions"` does not get past this check
 * (live probes, 2026-10-04, CLI 2.1.283). The built-ins stay fixed by `tools`. So `workspace` trusts the workspace's
 * config, and is for a workspace the host trusts (D29, Phase 3 review).
 */
const inheritedServers =
  (agentServers: readonly string[]): CanUseTool =>
  (toolName, input, { mcpServer }) => {
    const allowed =
      mcpServer !== undefined &&
      (SETTINGS_SOURCES.includes(mcpServer.source) ||
        (mcpServer.source === 'dynamic' && agentServers.includes(mcpServer.name)));
    return Promise.resolve(
      allowed
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: `${toolName} is not allowed in this session` },
    );
  };

export function claudeOptions(input: OptionsInput): Options {
  const { spec } = input;
  const inherits = inheritsWorkspace(spec);
  const builtins = spec.builtin === null ? [] : [...(claude.tools[spec.builtin].server ?? [])];
  const tools = inherits && builtins.length > 0 ? [...builtins, 'Skill'] : builtins;
  const agentServers = spec.tooling === 'full' ? Object.keys(spec.mcp) : [];
  const allowedTools = [
    ...tools,
    ...spec.tools.specs.map((tool) => `mcp__${TOOL_SERVER}__${tool.name}`),
    ...agentServers.map((name) => `mcp__${name}`),
  ];
  return {
    model: spec.model,
    ...(spec.effort ? { effort: spec.effort } : {}),
    abortController: input.abortController,
    env: { ...childEnv(input.env, claude.env), ...pick(spec.childEnv, claude.env), ...FIXED_ENV },
    tools,
    allowedTools,
    // The servers the session inherits are not known before it starts, and `allowedTools` takes no wildcard: at
    // `workspace` a tool no rule allows asks `canUseTool`, which allows a configured server's (D11). Elsewhere
    // `dontAsk` denies it.
    ...(inherits
      ? { permissionMode: 'default', canUseTool: inheritedServers(agentServers) }
      : { permissionMode: 'dontAsk' }),
    systemPrompt:
      builtins.length === 0
        ? { type: 'custom', prompt: PROMPT }
        : { type: 'preset', preset: 'claude_code' },
    settingSources: inherits ? ['user', 'project', 'local'] : [],
    ...(inherits ? {} : { strictMcpConfig: true }),
    // At `workspace`, a user's fallback setting would swap the model (D6); otherwise no claude.ai connector loads.
    settings: inherits
      ? { fallbackModel: [], enableAllProjectMcpServers: true, env: FIXED_ENV }
      : { disableClaudeAiConnectors: true, env: FIXED_ENV },
    mcpServers: {
      [TOOL_SERVER]: input.toolServer,
      ...Object.fromEntries(
        Object.entries(spec.tooling === 'full' ? spec.mcp : {}).map(([name, server]) => [
          name,
          mcpConfig(server),
        ]),
      ),
    },
    persistSession: true,
    ...(spec.output ? { outputFormat: { type: 'json_schema', schema: { ...spec.output } } } : {}),
    ...(spec.resumeId === undefined ? {} : { resume: spec.resumeId }),
  };
}
