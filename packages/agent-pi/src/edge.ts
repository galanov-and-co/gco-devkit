// The package's entry in a Worker (the `workerd` condition, and `@galanov-and-co/agent-pi/edge`): `pi({ auth })` for
// the core's edge build (D17 R2, RFC §6). It brings what that build has none of: the environment a Worker's sessions
// work in, and the file system a run's folder is written on (src/env-edge.ts). It reaches no `*.server.ts` module.
import { Harness } from '@earendil-works/pi-durable';
import type { BuiltHarness } from '@galanov-and-co/agent/harness';
import { EDGE_TMP_ROOT } from '@galanov-and-co/agent/harness/edge';

import { createPiHarnessOn } from './adapter.js';
import type { PiAuth, PiOptions } from './auth.js';
import { edgeFiles, edgeHost } from './env-edge.js';

/**
 * The Pi harness for the edge build, for
 * `createAgent({ harnesses: { pi: pi({ auth: { provider: 'fal', apiKey } }) } })` in a Worker. It starts nothing and
 * sends nothing: a run opens its own `Harness`, shared by its sessions (D4).
 */
export function pi(options: PiOptions): BuiltHarness<'pi', PiAuth> {
  return {
    id: 'pi',
    build: 'edge',
    auth: options.auth,
    adapter: createPiHarnessOn(edgeHost(EDGE_TMP_ROOT), {
      open: (storage, opened, context) => Harness.open(storage, opened, context),
    }),
    files: edgeFiles,
  };
}

export type { PiAuth, PiOptions } from './auth.js';
