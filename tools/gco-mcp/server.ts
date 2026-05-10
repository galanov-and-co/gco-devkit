#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { buildDocsIndex } from './tools/docs-index.js';
import { buildDocs } from './tools/docs.js';
import { buildProjectGuide } from './tools/project-guide.js';

const server = new McpServer({
  name: 'gco-mcp',
  version: '1.0.0',
});

server.registerTool(
  'projectGuide',
  {
    description: `Project development guide -- context, rules, skills, tooling, workflows, and available resources for further exploration. Call first to orient yourself. Returns: project description, AI workflow rules (from the universal gco-docs corpus), the project/core precedence rule, inlined root rules from both sources, the two-section knowledge catalog (Universal core + Project-specific), and any in-progress work detection.`,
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
    description: `Returns the full documentation catalog as two labeled sections (Universal core + Project-specific). Use to verify coverage: check which rules, procedures, and knowledge docs exist for affected areas, especially during compliance checks and code review. Catalog only — no workflow rules or project context (use projectGuide() for initial orientation).`,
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
    description: `Learn about this project by loading documentation. Use this to build context for your task: understand constraints (rules), follow procedures (how-to), and absorb domain knowledge (overview). Paths are corpus-relative: 'rules/git.md', 'rules/frontend/styling.md', 'how-to/ai/plan.md', 'overview/local-dev-mcp.md', 'planning/<initiative>/...' (project only). Each path is resolved against both the universal core (gco-docs) and the project corpus; if it exists in both, both versions are returned with source-labeled headers — apply the precedence rule from projectGuide(). Mix categories freely in one call. Call projectGuide() first to discover available paths.`,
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
  console.error('gco-mcp server running on stdio');
}

main().catch((error: unknown) => {
  console.error('Fatal error in main():', error);
  process.exit(1);
});
