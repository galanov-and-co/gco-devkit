#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { buildDocsIndex } from './tools/docs-index.js';
import { buildDocs } from './tools/docs.js';
import { buildProjectGuide } from './tools/project-guide.js';

const server = new McpServer({
  name: 'project-guide',
  version: '1.0.0',
});

server.registerTool(
  'projectGuide',
  {
    description: `Project development guide -- context, rules, skills, tooling, workflows, and available resources for further exploration. Call first to orient yourself. Returns: project description, AI workflow rules, inlined root rules, full knowledge catalog with per-file descriptions, and any in-progress work detection.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  () => {
    try {
      return { content: [{ type: 'text' as const, text: buildProjectGuide() }] };
    } catch (err) {
      return { content: [{ type: 'text' as const, text: `Error: ${String(err)}` }], isError: true };
    }
  },
);

server.registerTool(
  'docsIndex',
  {
    description: `Returns the full documentation catalog — all available rules, how-tos, and overviews with per-scope and per-file descriptions. Use to verify coverage: check which rules, procedures, and knowledge docs exist for affected areas, especially during compliance checks and code review. Catalog only — no workflow rules or project context (use projectGuide() for initial orientation).`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  () => {
    try {
      return { content: [{ type: 'text' as const, text: buildDocsIndex() }] };
    } catch (err) {
      return { content: [{ type: 'text' as const, text: `Error: ${String(err)}` }], isError: true };
    }
  },
);

server.registerTool(
  'docs',
  {
    description: `Learn about this project by loading documentation. Use this to build context for your task: understand constraints (rules), follow procedures (how-to), and absorb domain knowledge (overview). Paths must be full content-root paths. Use 'docs/core/rules/backend/code-quality.md' for a specific file, 'docs/core/rules/backend' for all files in a scope. Mix categories and layers freely in one call. Call projectGuide() first to discover available paths.`,
    inputSchema: { paths: z.array(z.string()).describe('Document paths to load') },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ paths }) => {
    try {
      return { content: [{ type: 'text' as const, text: buildDocs(paths) }] };
    } catch (err) {
      return { content: [{ type: 'text' as const, text: `Error: ${String(err)}` }], isError: true };
    }
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Project tools MCP server running on stdio');
}

main().catch((error: unknown) => {
  console.error('Fatal error in main():', error);
  process.exit(1);
});
