// The package's entry on Node: `pi({ auth })`, the Pi harness as `createAgent` of `@galanov-and-co/agent` takes it
// under the name `pi` (D17 R2). A Worker resolves the package to src/edge.ts instead.
import { Harness } from '@earendil-works/pi-durable';
import type { BuiltHarness } from '@galanov-and-co/agent/harness';

import { createPiHarness } from './adapter.server.js';
import type { PiAuth, PiOptions } from './auth.js';

/**
 * The Pi harness for the server build, for
 * `createAgent({ harnesses: { pi: pi({ auth: { provider: 'fal', apiKey } }) } })`. It starts nothing and sends
 * nothing: a run opens its own `Harness`, shared by its sessions (D4).
 */
export function pi(options: PiOptions): BuiltHarness<'pi', PiAuth> {
  return {
    id: 'pi',
    build: 'server',
    auth: options.auth,
    adapter: createPiHarness({
      open: (storage, opened, context) => Harness.open(storage, opened, context),
    }),
  };
}

export type { PiAuth, PiOptions } from './auth.js';
