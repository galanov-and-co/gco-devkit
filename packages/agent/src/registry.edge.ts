// The edge build's registry: every declaration, so a harness the build lacks is refused by name with what it needs,
// and the routing table filtered by the declarations' `builds`, which leaves no text category a cell (D18, D28). It
// carries no adapter and no file system: a host passes each harness in as its own package built it, and the harness
// brings the file system a Worker's run folder is written on (D17 R2, src/built.ts). It reaches no `*.server.ts`
// module.
import type { HarnessFactory, Registry } from './contracts.js';
import { harnesses, providers, routingTable } from './declarations/index.js';
import { createFalMedia } from './providers/fal/media.js';
import { filterTable } from './routing.js';

/** The run folder's root in a Worker (D16): the one writable directory of its file system. */
export const EDGE_TMP_ROOT = '/tmp';

const adapters: Readonly<Record<string, HarnessFactory>> = {};

export const edgeRegistry = {
  build: 'edge',
  harnesses,
  providers,
  adapters,
  // One provider per agent: it holds the prices that agent's key was given (D17).
  media: { fal: () => createFalMedia() },
  table: routingTable,
  routes: filterTable(routingTable, harnesses, 'edge'),
} as const satisfies Registry;
