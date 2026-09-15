#!/usr/bin/env node
/**
 * A minimal stdio MCP server exposing one tool, `blob(n)`, that returns `n`
 * numbered lines (`1` through `n`, one integer per line) — probe (b)'s tool-
 * result-ceiling fixture and probe (c)'s "same tool through a real MCP
 * server" half of the dynamicTools-vs-MCP comparison
 * (phase-2-llm-backends.md's Probes table, rows (b) and (c)).
 *
 * Deliberately plain ESM JavaScript, not TypeScript: both vendor CLIs spawn
 * this file directly as `command: 'node', args: [<this path>]` (Claude's
 * `tooling.mcp`, Codex's `config.mcp_servers`), so it must run standalone
 * with no build step. It sits outside this package's own tsconfig ("src"
 * only) and eslint config ("src" and "tests" TypeScript files only) globs —
 * neither type-checks nor lints it — which is acceptable for a tiny,
 * self-contained runtime fixture with no logic beyond string generation.
 *
 * Uses the low-level `Server` (not the high-level `McpServer`/`tool()`
 * helpers some SDKs require Zod for) so `inputSchema` is handed as plain
 * JSON Schema, matching `src/backends/claude.ts`'s own `buildToolServer`.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

function blob(n) {
  const lines = [];
  for (let i = 1; i <= n; i += 1) lines.push(String(i));
  return lines.join('\n');
}

const server = new Server(
  { name: 'blob-probe', version: '0.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: 'blob',
      description: 'Returns n numbered lines, one integer per line from 1 to n.',
      inputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
      _meta: { 'anthropic/alwaysLoad': true },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, (request) => {
  const { name, arguments: args } = request.params;
  if (name !== 'blob') {
    throw new Error(`blob-mcp-server: unknown tool "${name}"`);
  }
  const n = Number(args?.n ?? 0);
  return { content: [{ type: 'text', text: blob(n) }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
