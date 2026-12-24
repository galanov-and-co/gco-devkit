// The server build's registry: every declaration from the index and the routing table filtered by the declarations'
// `builds`. It carries no adapter: a host passes each harness in as its own package built it
// (src/built.ts), so this file imports no harness and no vendor package.
import type { HarnessFactory, Registry } from './contracts.js';
import { harnesses, providers, routingTable } from './declarations/index.js';
import { createFalMedia } from './providers/fal/media.js';
import { filterTable } from './routing.js';

const adapters: Readonly<Record<string, HarnessFactory>> = {};

export const serverRegistry = {
  build: 'server',
  harnesses,
  providers,
  adapters,
  // One provider per agent: it holds the prices that agent's key was given.
  media: { fal: () => createFalMedia() },
  table: routingTable,
  routes: filterTable(routingTable, harnesses, 'server'),
} as const satisfies Registry;
