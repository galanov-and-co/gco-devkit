// Codex's declaration and its place in the server registry (step 4.3), and its thread configuration over the matrix
// of effective level, workspace, transcript and inherited servers (step 4.7; RFC §9, D10, D11, D16, D29).
import { describe, expect, it } from 'vitest';

import type { BuiltinLevel, SessionSpec, ToolingLevel } from '../../../agent/src/contracts.js';
import { codex } from '../../../agent/src/declarations/codex.js';
import { harnesses } from '../../../agent/src/declarations/index.js';
import { serverRegistry } from '../../../agent/src/registry.server.js';
import { createAgent } from '../../../agent/src/server.js';
import {
  enabledServers,
  inheritedServers,
  PROMPT,
  resumeParams,
  startParams,
  turnParams,
} from '../../src/config.js';
import { codex as build } from '../../src/index.js';

describe('the codex declaration (RFC §6, D10, D29)', () => {
  it('declares every field the plan names', () => {
    expect(codex).toEqual({
      id: 'codex',
      builds: ['server'],
      needs: 'Node and the Codex binary',
      auth: ['subscription'],
      textProtocols: [],
      toolLevels: ['read', 'all'],
      tools: {
        read: { server: ['exec_command', 'write_stdin', 'apply_patch', 'view_image'] },
        all: { server: ['exec_command', 'write_stdin', 'apply_patch', 'view_image'] },
      },
      knownGaps: [
        'at `full` with no `builtin` entry the thread has no environment, so `AGENTS.md` is not sent',
        'on Codex 0.169.0 (gco-devkit#1427): at `none` the model is also offered `apply_patch`, `view_image` and the MCP resource tools (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`); at `read` and `all` the MCP resource tools; at `full` with no `builtin` entry `apply_patch` and `view_image`',
      ],
      midTurnInput: true,
      steerRefusal: true,
      structuredOutput: true,
      workspace: true,
      mcp: true,
      env: ['CODEX_HOME'],
    });
    expect(codex).not.toHaveProperty('resume');
  });

  it('is in the declarations index and the server registry, and its adapter comes built from this package', () => {
    expect(harnesses).toContain(codex);
    expect(serverRegistry.harnesses.map((d) => d.id)).toEqual(['claude', 'codex', 'pi']);
    expect(Object.keys(serverRegistry.adapters)).toEqual([]);
    const built = build({ auth: 'subscription' });
    expect(built).toMatchObject({ id: 'codex', build: 'server', auth: 'subscription' });
    expect(typeof built.adapter).toBe('function');
    expect(() => createAgent({ harnesses: { codex: built } })).not.toThrow();
  });
});

const echo = { command: 'node', args: ['echo.mjs'], env: { A: '1' } };
const remote = { url: 'https://mcp.example.invalid/', headers: { 'x-a': '1' } };
const schema = { type: 'object', properties: { n: { type: 'number' } } };
const tools = {
  specs: [{ name: 'lookup', description: 'Looks a word up.', input: schema }],
  call: () => Promise.resolve({ ok: true, text: '' }),
};

function spec(over: Partial<SessionSpec> = {}): SessionSpec {
  return {
    model: 'gpt-5.6-luna',
    effort: 'low',
    access: { kind: 'subscription' },
    tooling: 'builtin',
    builtin: 'read',
    tools,
    workspace: false,
    mcp: {},
    keepTranscript: false,
    ...over,
  };
}

interface Cell {
  readonly tooling: ToolingLevel;
  readonly builtin: BuiltinLevel | null;
  readonly workspace: boolean;
  readonly keepTranscript: boolean;
  readonly inherited: readonly string[];
}

const cells: Cell[] = [];
for (const [tooling, builtin] of [
  ['none', null],
  ['builtin', null],
  ['builtin', 'read'],
  ['builtin', 'all'],
  ['full', null],
  ['full', 'read'],
  ['full', 'all'],
] as const)
  for (const workspace of tooling === 'full' ? [false, true] : [false])
    for (const keepTranscript of [false, true])
      for (const inherited of [[], ['user-srv', 'proj-srv']])
        cells.push({ tooling, builtin, workspace, keepTranscript, inherited });

const CWD = '/work/dir';

describe('the thread configuration per level (D10, D11)', () => {
  it.each(cells.map((cell) => [JSON.stringify(cell), cell] as const))('%s', (_, cell) => {
    const session = spec({
      tooling: cell.tooling,
      builtin: cell.builtin,
      workspace: cell.workspace,
      keepTranscript: cell.keepTranscript,
      mcp: { echo, remote },
    });
    const params = startParams(session, { inherited: cell.inherited, cwd: CWD });
    const none = cell.builtin === null;
    const full = cell.tooling === 'full';
    const mcpServers = {
      ...(cell.workspace
        ? {}
        : Object.fromEntries(cell.inherited.map((name) => [name, { enabled: false }]))),
      ...(full
        ? {
            echo: { command: 'node', args: ['echo.mjs'], env: { A: '1' } },
            remote: { url: 'https://mcp.example.invalid/', http_headers: { 'x-a': '1' } },
          }
        : {}),
    };
    expect(params).toEqual({
      model: 'gpt-5.6-luna',
      cwd: CWD,
      approvalPolicy: 'on-request',
      sandbox: cell.builtin === 'all' ? 'workspace-write' : 'read-only',
      allowProviderModelFallback: false,
      dynamicTools: [
        {
          type: 'function',
          name: 'lookup',
          description: 'Looks a word up.',
          inputSchema: schema,
          deferLoading: false,
        },
      ],
      ...(none ? { environments: [], baseInstructions: PROMPT } : {}),
      config: {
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
          shell_snapshot: false,
          shell_tool: !none,
          ...(cell.workspace ? {} : { hooks: false }),
        },
        web_search: 'disabled',
        tools: { experimental_request_user_input: { enabled: false } },
        ...(cell.workspace ? {} : { project_doc_max_bytes: 0 }),
        ...(Object.keys(mcpServers).length > 0 ? { mcp_servers: mcpServers } : {}),
      },
    });
    // No `ephemeral` at any level: the rollout is kept for the run's life, `end()` removes it (D16, D29).
    expect(params).not.toHaveProperty('ephemeral');

    const resumed = resumeParams(session, { inherited: cell.inherited, cwd: CWD }, 'thread-1');
    const kept: Record<string, unknown> = { ...params };
    delete kept['dynamicTools'];
    delete kept['environments'];
    expect(resumed).toEqual({ threadId: 'thread-1', ...kept });
  });

  it('enables, for an MCP tool call, only the agent’s servers at full, plus the inherited ones with workspace (D11)', () => {
    const inherited = ['user-srv', 'proj-srv'];
    expect([...enabledServers(spec({ mcp: { echo } }), inherited)]).toEqual([]);
    expect([...enabledServers(spec({ tooling: 'full', mcp: { echo } }), inherited)]).toEqual([
      'echo',
    ]);
    expect([
      ...enabledServers(spec({ tooling: 'full', workspace: true, mcp: { echo } }), inherited),
    ]).toEqual(['echo', 'user-srv', 'proj-srv']);
  });

  it('passes a server with only its required fields as is', () => {
    const params = startParams(
      spec({
        tooling: 'full',
        mcp: { local: { command: 'srv' }, remote: { url: 'https://x.invalid/' } },
      }),
      { inherited: [], cwd: CWD },
    );
    expect((params['config'] as { mcp_servers: unknown }).mcp_servers).toEqual({
      local: { command: 'srv' },
      remote: { url: 'https://x.invalid/' },
    });
  });

  it('reads the inherited server names from the config/read answer', () => {
    expect(inheritedServers({ config: { mcp_servers: { a: {}, b: { enabled: true } } } })).toEqual([
      'a',
      'b',
    ]);
    expect(inheritedServers({ config: { mcp_servers: null } })).toEqual([]);
    expect(inheritedServers({ config: {} })).toEqual([]);
    expect(inheritedServers(undefined)).toEqual([]);
  });

  it('gives each turn its effort, the output schema when the spec has one, and no environment at none', () => {
    expect(turnParams(spec())).toEqual({ effort: 'low' });
    expect(turnParams(spec({ effort: undefined, output: schema }))).toEqual({
      outputSchema: schema,
    });
    expect(turnParams(spec({ tooling: 'none', builtin: null }))).toEqual({
      effort: 'low',
      environments: [],
    });
  });

  it('uses the same short system prompt as Claude at none', () => {
    expect(PROMPT).toBe(
      'You are a tool-calling assistant. Use only the tools you were given and answer the user directly.',
    );
  });
});
