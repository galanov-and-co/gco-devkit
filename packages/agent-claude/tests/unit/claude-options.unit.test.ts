// Claude's declaration and its place in the server registry (step 3.2), and its session options over the full
// matrix of tooling, workspace, transcript, output and built-in entry (step 3.5, RFC §9, D10, D11, D15).
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';

import type { BuiltinLevel, SessionSpec, ToolingLevel } from '../../../agent/src/contracts.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import { harnesses } from '../../../agent/src/declarations/index.js';
import { serverRegistry } from '../../../agent/src/registry.server.js';
import { createAgent } from '../../../agent/src/server.js';
import { claude as build } from '../../src/index.js';
import { claudeOptions, FIXED_ENV, PROMPT } from '../../src/options.js';

describe('the claude declaration (RFC §6, D10, D29)', () => {
  it('declares every field the plan names', () => {
    expect(claude).toEqual({
      id: 'claude',
      builds: ['server'],
      needs: 'Node and the Claude Code binary',
      auth: ['subscription'],
      textProtocols: [],
      toolLevels: ['read', 'all'],
      tools: {
        read: { server: ['Read', 'Grep', 'Glob'] },
        all: { server: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'] },
      },
      knownGaps: [
        'a process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`',
      ],
      midTurnInput: true,
      steerRefusal: false,
      structuredOutput: true,
      workspace: true,
      mcp: true,
      env: ['CLAUDE_CONFIG_DIR'],
    });
  });

  it('is in the declarations index and the server registry, and its adapter comes built from this package', () => {
    expect(harnesses).toContain(claude);
    expect(serverRegistry.harnesses.map((d) => d.id)).toEqual(['claude', 'codex', 'pi']);
    expect(Object.keys(serverRegistry.adapters)).toEqual([]);
    const built = build({ auth: 'subscription' });
    expect(built).toMatchObject({ id: 'claude', build: 'server', auth: 'subscription' });
    expect(typeof built.adapter).toBe('function');
    expect(() => createAgent({ harnesses: { claude: built } })).not.toThrow();
  });
});

const toolServer = {
  type: 'sdk',
  name: 'gco',
  instance: {},
} as unknown as McpSdkServerConfigWithInstance;
const echo = { command: 'node', args: ['echo.mjs'] };
const remote = { url: 'https://mcp.example.invalid/', headers: { 'x-a': '1' } };
const schema = { type: 'object', properties: { n: { type: 'number' } } };

interface Cell {
  readonly tooling: ToolingLevel;
  readonly workspace: boolean;
  readonly keepTranscript: boolean;
  readonly output: boolean;
  /** The agent's `builtin` entry, or none. */
  readonly entry: BuiltinLevel | null;
}

const cells: Cell[] = [];
for (const tooling of ['none', 'builtin', 'full'] as const)
  for (const workspace of [false, true])
    for (const keepTranscript of [false, true])
      for (const output of [false, true])
        for (const entry of [null, 'read', 'all'] as const)
          cells.push({ tooling, workspace, keepTranscript, output, entry });

/** The spec the core builds for a cell (run.ts): no built-ins at `none`, workspace and mcp only at `full`. */
function specOf(cell: Cell): SessionSpec {
  return {
    model: 'haiku',
    effort: 'low',
    access: { kind: 'subscription' },
    tooling: cell.tooling,
    builtin: cell.tooling === 'none' ? null : cell.entry,
    tools: {
      specs: [{ name: 'echo', description: 'echo', input: { type: 'object' } }],
      call: () => Promise.resolve({ ok: true, text: '' }),
    },
    workspace: cell.tooling === 'full' && cell.workspace,
    mcp: cell.tooling === 'full' ? { echo, remote } : {},
    keepTranscript: cell.keepTranscript,
    ...(cell.output ? { output: schema } : {}),
  };
}

const name = (cell: Cell) =>
  `${cell.tooling} workspace=${String(cell.workspace)} transcript=${String(cell.keepTranscript)} output=${String(cell.output)} builtin=${String(cell.entry)}`;

describe('claudeOptions (RFC §9, D10, D11)', () => {
  describe('at workspace, canUseTool on the MCP server source (D29, Phase 3 review)', () => {
    const options = claudeOptions({
      spec: specOf({
        tooling: 'full',
        workspace: true,
        keepTranscript: false,
        output: false,
        entry: 'read',
      }),
      toolServer,
      abortController: new AbortController(),
      env: {},
    });
    const ask = (toolName: string, mcpServer?: { name: string; source: string }) =>
      options.canUseTool!(
        toolName,
        {},
        {
          signal: new AbortController().signal,
          toolUseID: 't',
          requestId: 'r',
          ...(mcpServer ? { mcpServer } : {}),
        },
      );
    // The values the CLI 2.1.283 stamps (`sU()`: 'sdk', 'plugin', else the server's scope).
    it.each([
      ['user', 'mine', 'allow'],
      ['project', 'proj', 'allow'],
      ['local', 'here', 'allow'],
      ['dynamic', 'echo', 'allow'],
      ['dynamic', 'remote', 'allow'],
      ['dynamic', 'other', 'deny'],
      ['claudeai', 'claude.ai Gmail', 'deny'],
      ['plugin', 'plugin:p:s', 'deny'],
      ['managed', 'corp', 'deny'],
      ['enterprise', 'corp', 'deny'],
      ['agent', 'sub', 'deny'],
      ['sdk', 'gco', 'deny'],
      // An agent.mcp name is admitted only as `dynamic`: another source's server of that name is not the agent's.
      ['claudeai', 'echo', 'deny'],
      ['plugin', 'echo', 'deny'],
      ['managed', 'remote', 'deny'],
    ])('source %s, server %s: %s', async (source, server, behavior) => {
      expect(await ask(`mcp__${server}__x`, { name: server, source })).toMatchObject({ behavior });
    });

    it('denies a tool with no MCP server', async () => {
      expect(await ask('WebFetch')).toMatchObject({ behavior: 'deny' });
      expect(await ask('mcp__proj__ping')).toMatchObject({ behavior: 'deny' });
    });
  });

  it('covers the whole matrix: 3 tooling levels x workspace x transcript x output x 3 built-in entries', () => {
    expect(cells).toHaveLength(72);
  });

  it.each(cells.map((cell) => [name(cell), cell] as const))('%s', (_label, cell) => {
    const spec = specOf(cell);
    const abortController = new AbortController();
    const options = claudeOptions({ spec, toolServer, abortController, env: { PATH: '/bin' } });
    const level = spec.builtin;
    const inherits = cell.tooling === 'full' && cell.workspace;
    const builtins = level === null ? [] : [...claude.tools[level].server];
    const tools = inherits && level !== null ? [...builtins, 'Skill'] : builtins;
    expect(options.tools).toEqual(tools);
    expect(options.allowedTools).toEqual([
      ...tools,
      'mcp__gco__echo',
      ...(cell.tooling === 'full' ? ['mcp__echo', 'mcp__remote'] : []),
    ]);
    // An inherited server's tools are unknown before the session starts: at `workspace`, a tool no rule allows asks
    // `canUseTool`, which allows only a configured server's (D11); elsewhere nothing is asked.
    expect(options.permissionMode).toBe(inherits ? 'default' : 'dontAsk');
    expect(typeof options.canUseTool).toBe(inherits ? 'function' : 'undefined');
    expect(options.systemPrompt).toEqual(
      level === null
        ? { type: 'custom', prompt: PROMPT }
        : { type: 'preset', preset: 'claude_code' },
    );
    expect(options.settingSources).toEqual(inherits ? ['user', 'project', 'local'] : []);
    expect(options.strictMcpConfig).toBe(inherits ? undefined : true);
    // The flag layer's `env` wins over user, project and local settings' `env` (D29, 2026-10-04).
    expect(options.settings).toEqual(
      inherits
        ? { fallbackModel: [], enableAllProjectMcpServers: true, env: FIXED_ENV }
        : { disableClaudeAiConnectors: true, env: FIXED_ENV },
    );
    expect(options).not.toHaveProperty('fallbackModel');
    expect(Object.keys(options.mcpServers ?? {})).toEqual(
      cell.tooling === 'full' ? ['gco', 'echo', 'remote'] : ['gco'],
    );
    expect(options.mcpServers?.['gco']).toBe(toolServer);
    if (cell.tooling === 'full') {
      expect(options.mcpServers?.['echo']).toEqual({
        type: 'stdio',
        command: 'node',
        args: ['echo.mjs'],
      });
      expect(options.mcpServers?.['remote']).toEqual({ type: 'http', ...remote });
    }
    // Kept for the session's life whatever the log (D29); the run's end removes it without one.
    expect(options.persistSession).toBe(true);
    expect(options.outputFormat).toEqual(cell.output ? { type: 'json_schema', schema } : undefined);
    expect(options.model).toBe('haiku');
    expect(options.effort).toBe('low');
    expect(options.abortController).toBe(abortController);
    expect(options).not.toHaveProperty('resume');
    for (const list of [options.tools, options.allowedTools])
      expect(list as string[]).not.toContain('Task');
  });

  it('resumes the transcript it is given, and maps each effort as itself', () => {
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      const spec = { ...specOf(cells[0]!), effort, resumeId: 'transcript-1' };
      const options = claudeOptions({
        spec,
        toolServer,
        abortController: new AbortController(),
        env: {},
      });
      expect(options.resume).toBe('transcript-1');
      expect(options.effort).toBe(effort);
    }
    const noEffort: SessionSpec = { ...specOf(cells[0]!) };
    delete (noEffort as { effort?: string }).effort;
    expect(
      claudeOptions({
        spec: noEffort,
        toolServer,
        abortController: new AbortController(),
        env: {},
      }),
    ).not.toHaveProperty('effort');
  });

  it('gives the child only the allowlist, its CLAUDE_CONFIG_DIR, and from spec.childEnv only that (D15, D29)', () => {
    const env = { PATH: '/bin', ANTHROPIC_API_KEY: 'decoy', CLAUDE_CONFIG_DIR: '/a' };
    const base = specOf(cells[0]!);
    const options = (childEnv?: Record<string, string>) =>
      claudeOptions({
        spec: { ...base, ...(childEnv ? { childEnv } : {}) },
        toolServer,
        abortController: new AbortController(),
        env,
      }).env;
    expect(options()).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/a', ...FIXED_ENV });
    expect(options({ CLAUDE_CONFIG_DIR: '/b', ANTHROPIC_API_KEY: 'x' })).toEqual({
      PATH: '/bin',
      CLAUDE_CONFIG_DIR: '/b',
      ...FIXED_ENV,
    });
  });

  it('turns background work off in every cell, in the child env and the flag settings env (D29, 2026-10-04)', () => {
    expect(FIXED_ENV).toEqual({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' });
    for (const cell of cells) {
      const options = claudeOptions({
        spec: specOf(cell),
        toolServer,
        abortController: new AbortController(),
        env: { PATH: '/bin' },
      });
      expect(options.env?.['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'], name(cell)).toBe('1');
      const settings = options.settings as { env?: Record<string, string> };
      expect(settings.env?.['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'], name(cell)).toBe('1');
    }
  });
});
