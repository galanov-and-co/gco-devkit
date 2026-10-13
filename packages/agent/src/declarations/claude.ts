// Claude's declaration, as pure data (D28): what the harness supports, read by the declarations index and the
// registries. The adapter itself is its own package's, @galanov-and-co/agent-claude.
import type { HarnessDeclaration } from '../contracts.js';

export const claude = {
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
  // The background switch covers the CLI's own mechanisms only (D29, 2026-10-04).
  knownGaps: [
    'a process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`',
  ],
  midTurnInput: true,
  steerRefusal: false,
  structuredOutput: true,
  workspace: true,
  mcp: true,
  env: ['CLAUDE_CONFIG_DIR'],
} as const satisfies HarnessDeclaration;
