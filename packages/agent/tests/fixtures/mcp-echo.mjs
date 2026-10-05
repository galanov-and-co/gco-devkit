// A stdio MCP server with one tool, `ping`, for the live cases (L2, L3, L24): it answers `pong` and the text it was
// given, so a case reads the call's result in the transcript.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'echo', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: 'ping',
      description: 'Answers pong followed by the given text.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, (request) => {
  const text =
    typeof request.params.arguments?.text === 'string' ? request.params.arguments.text : '';
  return { content: [{ type: 'text', text: `pong ${text}`.trim() }] };
});

await server.connect(new StdioServerTransport());
