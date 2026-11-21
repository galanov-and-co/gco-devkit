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
  // The lockdown that held these sets on Codex 0.157.1 holds on the pinned 0.169.0 only at `full` with a `builtin`
  // entry; the gap ships open by the owner's ruling of 2026-11-21 until gco-devkit#1427 lands.
  knownGaps: [
    'at `full` with no `builtin` entry the thread has no environment, so `AGENTS.md` is not sent',
    'on Codex 0.169.0 (gco-devkit#1427): at `none` the model is also offered `apply_patch`, `view_image` and the MCP resource tools (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`); at `read` and `all` the MCP resource tools; at `full` with no `builtin` entry `apply_patch` and `view_image`',
  ],
  midTurnInput: true,
  steerRefusal: true,
  structuredOutput: true,
  workspace: true,
  mcp: true,
  env: ['CODEX_HOME'],
} as const satisfies HarnessDeclaration;
