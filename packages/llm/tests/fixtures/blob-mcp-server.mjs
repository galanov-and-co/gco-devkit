#!/usr/bin/env node
/**
 * A minimal stdio MCP server exposing one tool, `blob(n)`, that returns
 * content sized to approximately `n` ESTIMATED TOKENS — using the plan's own
 * estimator, characters ÷ 4 (devkit/planning/20260828-wiki-context-retrieval/
 * decisions.md D5) — as numbered lines (`1`, `2`, `3`, ...) with one interior
 * line overwritten by a marker derived from `n` by hash. Probe (b)'s
 * tool-result-ceiling fixture and probe (c)'s "same tool through a real MCP
 * server" half of the dynamicTools-vs-MCP comparison
 * (phase-2-llm-backends.md's Probes table, rows (b) and (c)).
 *
 * The generator itself lives in `./blob.mjs`, imported by this file and by
 * `tests/probes.integration.test.ts`, so both routes return identical bytes
 * for the same `n` by construction rather than by two copies promising each
 * other they will.
 *
 * Deliberately plain ESM JavaScript, not TypeScript: both vendor CLIs spawn
 * this file directly as `command: 'node', args: [<this path>]` (Claude's
 * `tooling.mcp`, Codex's `config.mcp_servers`), so it must run standalone
 * with no build step. It sits outside this package's own eslint config
 * ("src" and "tests" TypeScript files only) glob — it is not linted — which
 * is acceptable for a tiny, self-contained runtime fixture with no logic
 * beyond string generation.
 *
 * Uses the low-level `Server` (not the high-level `McpServer`/`tool()`
 * helpers some SDKs require Zod for) so `inputSchema` is handed as plain
 * JSON Schema, matching `src/backends/claude.ts`'s own `buildToolServer`.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { generateBlob } from './blob.mjs';

const server = new Server(
  { name: 'blob-probe', version: '0.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: 'blob',
      description:
        'Returns content sized to approximately n estimated tokens (characters ÷ 4), as numbered lines with one interior line overwritten by a unique marker.',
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
  return { content: [{ type: 'text', text: generateBlob(n).text }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
