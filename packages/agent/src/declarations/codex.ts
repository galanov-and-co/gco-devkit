// Codex's declaration, as pure data (D28): what the harness supports, read by the declarations index and the
// registries. The adapter itself is its own package's, @galanov-and-co/agent-codex.
import type { HarnessDeclaration } from '../contracts.js';

export const codex = {
  id: 'codex',
  builds: ['server'],
  needs: 'Node and the Codex binary',
  auth: ['subscription'],
  textProtocols: [],
  toolLevels: ['read', 'all'],
  // The tools nested in `exec` beside ours at each level; `exec` and `wait` themselves are accepted residue (D10, D11).
  tools: {
    read: { server: ['exec_command', 'write_stdin', 'apply_patch', 'view_image'] },
    all: { server: ['exec_command', 'write_stdin', 'apply_patch', 'view_image'] },
  },
  // Keeping an environment there would add `apply_patch` and `view_image` beyond D10's set (D29, 2026-10-05).
  knownGaps: [
    'at `full` with no `builtin` entry the thread has no environment, so `AGENTS.md` is not sent',
  ],
  midTurnInput: true,
  steerRefusal: true,
  structuredOutput: true,
  workspace: true,
  mcp: true,
  env: ['CODEX_HOME'],
} as const satisfies HarnessDeclaration;
