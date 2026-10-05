// Each tooling level's exact tool list (RFC §8, D3, D10): the vendor's tools at the agent's `builtin` level, and ours.
import { resolve } from 'node:path';
import { expect } from 'vitest';

import type { CaseContext, ContractCase, Need } from './case.js';
import { builtinLevel, expectDone, runOn } from './common.js';
import type { BuiltinLevel, McpServer, ToolingLevel } from '../../../src/contracts.js';
import { builtin, defineTool, type ToolEntry } from '../../../src/tools/presets.js';

const probe = defineTool({
  name: 'contract_probe',
  description: 'Returns the word ok. Do not call it.',
  input: { type: 'object', properties: {} },
  handler: () => 'ok',
});

/** The agent's own MCP server: the stdio fixture with one tool, `ping`, reported as `echo/ping`. */
const echo: Record<string, McpServer> = {
  echo: {
    command: process.execPath,
    args: [resolve(import.meta.dirname, '../../fixtures/mcp-echo.mjs')],
  },
};

/** The tools a session at `tooling` must report: the declaration's list for the level, ours, and the servers'. */
function expected(ctx: CaseContext, level: BuiltinLevel | null, mcp: boolean): string[] {
  const build = ctx.adapter.build ?? 'server';
  const vendor = level === null ? [] : (ctx.adapter.declaration.tools[level][build] ?? []);
  return [...vendor, probe.name, ...(mcp ? ['echo/ping'] : [])].sort();
}

interface ToolingCase {
  readonly name: string;
  /** The session's tooling level. */
  readonly tooling: ToolingLevel;
  /** The agent's `builtin` entry. */
  readonly level: BuiltinLevel;
  /** The built-in level whose tools the session must report, or none. */
  readonly reported: BuiltinLevel | null;
  readonly needs: Need[];
  /** Whether the agent declares the `echo` MCP server. */
  readonly mcp?: boolean;
}

function toolingCase(options: ToolingCase): ContractCase {
  const { name, tooling, level } = options;
  return {
    name,
    kind: 'text',
    needs: options.needs,
    async run(ctx) {
      const tools: ToolEntry[] = [builtin(level), probe];
      const events = await runOn(
        ctx,
        { input: 'Reply with the single word ok.', tooling },
        { tools, ...(options.mcp ? { mcp: echo } : {}) },
      );
      expectDone(events);
      const [start] = ctx.seen.starts;
      expect(start?.spec.tooling).toBe(tooling);
      if (start === undefined) throw new Error('the harness was never started');
      expect([...ctx.adapter.observedTools(start.spec)].sort()).toEqual(
        expected(ctx, options.reported, options.mcp === true),
      );
    },
  };
}

export const toolingCases: readonly ContractCase[] = [
  toolingCase({ name: 'tooling-none', tooling: 'none', level: 'all', reported: null, needs: [] }),
  toolingCase({
    name: 'tooling-read',
    tooling: 'builtin',
    level: 'read',
    reported: 'read',
    needs: [builtinLevel('read')],
  }),
  toolingCase({
    name: 'tooling-all',
    tooling: 'builtin',
    level: 'all',
    reported: 'all',
    needs: [builtinLevel('all')],
  }),
  toolingCase({
    name: 'tooling-full',
    tooling: 'full',
    level: 'all',
    reported: 'all',
    // Outside the workspace nothing inherited is dropped (D10), so a leaked connector or a missing `echo/ping` shows.
    mcp: true,
    needs: [
      builtinLevel('all'),
      {
        capability: 'does not support workspace settings or mcp servers',
        met: (declaration) => declaration.mcp,
        attempt: (ctx) => ctx.agent({ mcp: echo }).run({ input: 'x', model: ctx.model }),
      },
    ],
  }),
];
