// The edge build's registry: every declaration, so a harness the build lacks is refused by name with what it needs,
// the one adapter a Worker can carry, and the routing table filtered by the declarations' `builds`, which leaves no
// text category a cell (D18, D28). The only edge file that names adapters; it reaches no `*.server.ts` module.
import { Harness } from '@earendil-works/pi-durable';

import type { AgentInternals } from './agent.js';
import type { HarnessFactory, Registry } from './contracts.js';
import { harnesses, providers, routingTable } from './declarations/index.js';
import { createPiHarnessOn } from './harnesses/pi/adapter.js';
import { edgeFiles, edgeHost } from './harnesses/pi/env-edge.js';
import { createFalMedia } from './providers/fal/media.js';
import { filterTable } from './routing.js';

/** The run folder's root in a Worker (D16): the one writable directory of its file system. */
export const EDGE_TMP_ROOT = '/tmp';

/** What the edge entry supplies an agent: the run folder's root, and the edge build's file system to write it on. */
export const edgeInternals: AgentInternals = { tmpRoot: EDGE_TMP_ROOT, files: edgeFiles };

const adapters: Readonly<Record<string, HarnessFactory>> = {
  // One `Harness` per run, shared by its sessions (D4).
  pi: createPiHarnessOn(edgeHost(EDGE_TMP_ROOT), {
    open: (storage, options, context) => Harness.open(storage, options, context),
  }),
};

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
