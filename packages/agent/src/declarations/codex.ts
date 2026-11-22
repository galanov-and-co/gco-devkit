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
  // The tools nested in `exec` beside ours at each level (D10, D11). Accepted residue, inert by design: `exec` and
  // `wait` themselves; on Codex 0.169.0, which has no switch for them, `apply_patch` on a thread with no environment
  // (`none`, and `full` with no `builtin` entry), refused when called, and the MCP resource tools at every level,
  // which below `full` reach no server, since none is enabled there.
  tools: {
    read: { server: ['exec_command', 'write_stdin', 'apply_patch', 'view_image'] },
    all: { server: ['exec_command', 'write_stdin', 'apply_patch', 'view_image'] },
  },
  knownGaps: [
    'at `full` with no `builtin` entry the thread has no environment, so a leaked `apply_patch` is refused, and `AGENTS.md` is not sent',
  ],
  midTurnInput: true,
  steerRefusal: true,
  structuredOutput: true,
  workspace: true,
  mcp: true,
  env: ['CODEX_HOME'],
} as const satisfies HarnessDeclaration;
