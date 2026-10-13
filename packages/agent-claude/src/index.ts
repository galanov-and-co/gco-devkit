// The package's entry: `claude({ auth })`, the Claude harness as `createAgent` of `@galanov-and-co/agent` takes it
// under the name `claude` (D17 R2). The vendor's SDK and its bundled binary come with this package's own
// `@anthropic-ai/claude-agent-sdk` dependency.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { BuiltHarness } from '@galanov-and-co/agent/harness';

import { createClaudeHarness } from './adapter.js';

/** What Claude takes: the login Claude Code stored for a subscription, and no key (D15). */
export interface ClaudeOptions {
  readonly auth: 'subscription';
}

/**
 * The Claude harness for the server build, for
 * `createAgent({ harnesses: { claude: claude({ auth: 'subscription' }) } })`. It starts nothing: each session starts
 * its own `query()`.
 */
export function claude(options: ClaudeOptions): BuiltHarness<'claude', 'subscription'> {
  return {
    id: 'claude',
    build: 'server',
    auth: options.auth,
    adapter: createClaudeHarness({ query }),
  };
}
