// The server build's registry: every declaration from the index, the adapters the server carries, and
// the routing table filtered by the declarations' `builds` (D18, D28). The only server file that names adapters.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { Harness } from '@earendil-works/pi-durable';

import type { HarnessFactory, Registry } from './contracts.js';
import { harnesses, providers, routingTable } from './declarations/index.js';
import { createClaudeHarness } from './harnesses/claude/adapter.js';
import { createCodexHarness } from './harnesses/codex/adapter.js';
import { stdioTransport } from './harnesses/codex/transport.js';
import { createPiHarness } from './harnesses/pi/adapter.server.js';
import { createFalMedia } from './providers/fal/media.js';
import { filterTable } from './routing.js';

const adapters: Readonly<Record<string, HarnessFactory>> = {
  claude: createClaudeHarness({ query }),
  // One app-server per session (D20).
  codex: createCodexHarness({ transport: stdioTransport() }),
  // One `Harness` per run, shared by its sessions (D4).
  pi: createPiHarness({
    open: (storage, options, context) => Harness.open(storage, options, context),
  }),
};

export const serverRegistry = {
  build: 'server',
  harnesses,
  providers,
  adapters,
  // One provider per agent: it holds the prices that agent's key was given (D17).
  media: { fal: () => createFalMedia() },
  table: routingTable,
  routes: filterTable(routingTable, harnesses, 'server'),
} as const satisfies Registry;
