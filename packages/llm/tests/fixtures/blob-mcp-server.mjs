#!/usr/bin/env node
/**
 * A minimal stdio MCP server exposing one tool, `blob(n)`, that returns
 * content sized to approximately `n` ESTIMATED TOKENS — using the plan's own
 * estimator, characters ÷ 4 (devkit/planning/20260828-wiki-context-retrieval/
 * decisions.md D5) — as numbered lines (`1`, `2`, `3`, ...) with one interior
 * line overwritten by a unique sentinel marker. Probe (b)'s tool-result-
 * ceiling fixture and probe (c)'s "same tool through a real MCP server" half
 * of the dynamicTools-vs-MCP comparison (phase-2-llm-backends.md's Probes
 * table, rows (b) and (c)).
 *
 * `generateBlob` below must stay byte-for-byte identical to the copy in
 * `tests/probes.integration.test.ts` (the in-process/dynamicTools route uses
 * that copy) — both are pure functions of `n` alone, so identical code
 * produces identical output, including the same sentinel line number and
 * value, on both routes.
 *
 * Sizing by *lines* alone (the previous version of this fixture) rather than
 * by estimated tokens put the four probe sizes nowhere near the probe
 * table's intent: `blob(110000)` returned 110,000 numbered lines, whose
 * digits-plus-newlines total ≈ 659,000 characters ≈ 165,000 estimated
 * tokens — over 50% more than the 110,000-token size the call asked for
 * (measurements.md §4's "no documented ceiling" note is what this probe
 * exists to pin down; a mis-sized fixture would pin down the wrong number).
 * The interior sentinel (rather than checking only the last line) is what
 * lets probe (b) tell an intact result apart from Codex's own truncation
 * shape, which keeps the head and the tail and drops the middle
 * (measurements.md §4) — a check of only the last line cannot see that kind
 * of truncation at all.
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

/**
 * `n` is a target size in ESTIMATED TOKENS (characters ÷ 4). Builds numbered
 * lines until the running character count reaches `n * 4`, then overwrites
 * the line closest to the middle with a unique sentinel so an intactness
 * check can ask for interior content instead of only the last line.
 */
function generateBlob(n) {
  const targetChars = n * 4;
  const lines = [];
  let chars = 0;
  let i = 0;
  while (chars < targetChars) {
    i += 1;
    const line = String(i);
    chars += line.length + 1; // +1 for the newline that joins it
    lines.push(line);
  }
  const sentinelLine = Math.floor(lines.length / 2) + 1; // 1-indexed
  const sentinelValue = `SENTINEL-${sentinelLine}-${n}`;
  lines[sentinelLine - 1] = sentinelValue;
  return { text: lines.join('\n'), totalLines: lines.length, sentinelLine, sentinelValue };
}

const server = new Server(
  { name: 'blob-probe', version: '0.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: 'blob',
      description:
        'Returns content sized to approximately n estimated tokens (characters ÷ 4), as numbered lines with one interior line overwritten by a unique sentinel marker.',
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
