// Our tools as Claude's in-process MCP server `gco` (D13), on the MCP SDK's low-level request handlers so each JSON
// Schema passes through as written. Every listing and every result carries `anthropic/alwaysLoad`, so no tool hides
// behind tool search, and with a cap `anthropic/maxResultSizeChars`, which the CLI honours per tool.

import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { SessionTools, ToolSpec } from '@galanov-and-co/agent/harness';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'node:crypto';

import { TOOL_SERVER } from './options.js';

const metaOf = (spec: ToolSpec | undefined): Record<string, unknown> => ({
  'anthropic/alwaysLoad': true,
  ...(spec?.maxResultChars === undefined
    ? {}
    : { 'anthropic/maxResultSizeChars': spec.maxResultChars }),
});

/** The `gco` server for one session: its listing is `tools.specs`, and each call goes to `tools.call`. */
export function toolServer(tools: SessionTools): McpSdkServerConfigWithInstance {
  const server = new McpServer(
    { name: TOOL_SERVER, version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  const byName = new Map(tools.specs.map((spec) => [spec.name, spec]));
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.specs.map((spec) => ({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.input as { type: 'object' },
      _meta: metaOf(spec),
    })),
  }));
  server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    const spec = byName.get(name);
    if (spec === undefined)
      return {
        content: [{ type: 'text', text: `unknown tool ${name}` }],
        isError: true,
        _meta: metaOf(spec),
      };
    // The MCP request carries no tool-use id, so the call gets its own.
    const result = await tools.call({
      callId: randomUUID(),
      name,
      args: request.params.arguments ?? {},
    });
    return {
      content: [{ type: 'text', text: result.text }],
      isError: !result.ok,
      _meta: metaOf(spec),
    };
  });
  return { type: 'sdk', name: TOOL_SERVER, instance: server };
}
