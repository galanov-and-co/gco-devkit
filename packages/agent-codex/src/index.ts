// The package's entry: `codex({ auth })`, the Codex harness as `createAgent` of `@galanov-and-co/agent` takes it
// under the name `codex` (D17 R2). The vendor's binary comes with this package's own `@openai/codex` dependency.
import type { BuiltHarness } from '@galanov-and-co/agent/harness';

import { createCodexHarness } from './adapter.js';
import { stdioTransport } from './transport.js';

/** What Codex takes: the login the Codex CLI stored for a ChatGPT subscription, and no key (D15). */
export interface CodexOptions {
  readonly auth: 'subscription';
}

/**
 * The Codex harness for the server build, for `createAgent({ harnesses: { codex: codex({ auth: 'subscription' }) } })`.
 * It starts nothing: each session starts its own app-server (D20).
 */
export function codex(options: CodexOptions): BuiltHarness<'codex', 'subscription'> {
  return {
    id: 'codex',
    build: 'server',
    auth: options.auth,
    adapter: createCodexHarness({ transport: stdioTransport() }),
  };
}
