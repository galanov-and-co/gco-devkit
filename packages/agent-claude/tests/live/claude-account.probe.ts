// Step 3.7's probe, run once by hand, not part of the suite: `accountInfo()` under the stored login and under each
// credential variable set to a dummy value, on the allowlisted environment (D15). It prints each field (the email
// and organization only as present or absent) and writes each reading as a replay frame marked `source: 'probe'`,
// `tests/contract/recordings/claude/guard-<variant>.json`. Run: `pnpm exec tsx tests/live/claude-account.probe.ts`.
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import { recordingQuery, SDK_PACKAGE, SDK_VERSION } from './claude-query.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import { childEnv } from '../../../agent/src/harnesses/child-env.js';
import { writeProbe } from '../../../agent/tests/contract/record.js';

const VARIANTS: readonly { readonly name: string; readonly variable?: string }[] = [
  { name: 'login' },
  { name: 'anthropic-api-key', variable: 'ANTHROPIC_API_KEY' },
  { name: 'anthropic-auth-token', variable: 'ANTHROPIC_AUTH_TOKEN' },
  { name: 'claude-code-oauth-token', variable: 'CLAUDE_CODE_OAUTH_TOKEN' },
];

/** A prompt that never yields, so the CLI starts and answers control requests without a turn. */
async function* silent(signal: AbortSignal): AsyncGenerator<SDKUserMessage> {
  await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
}

const FIELDS = ['apiProvider', 'subscriptionType', 'tokenSource', 'apiKeySource'] as const;

for (const variant of VARIANTS) {
  const recorder = recordingQuery();
  const stop = new AbortController();
  const env = {
    ...childEnv(process.env, claude.env),
    ...(variant.variable ? { [variant.variable]: `decoy-${variant.variable}` } : {}),
  };
  const q = recorder.query({
    prompt: silent(stop.signal),
    options: { env, tools: [], settingSources: [], strictMcpConfig: true, persistSession: false },
  });
  const draining = (async () => {
    // The recorder keeps every message.
    for await (const message of q) void message;
  })().catch(() => undefined);
  const info = await q.accountInfo();
  q.close();
  stop.abort();
  await draining;
  const fields = FIELDS.map((field) => `${field}=${JSON.stringify(info[field])}`).join(' ');
  const presence = `email=${info.email ? 'present' : 'absent'} organization=${info.organization ? 'present' : 'absent'}`;
  console.log(`${variant.name}: ${fields} ${presence}`);
  const written = writeProbe({
    adapter: 'claude',
    name: `guard-${variant.name}`,
    probe: {
      vendor: SDK_PACKAGE,
      version: SDK_VERSION,
      recordedAt: new Date().toISOString(),
      source: 'probe',
      case: 'subscription-guard',
      variant: variant.name,
      ...(variant.variable ? { variable: variant.variable } : {}),
      frames: recorder.frames,
    },
  });
  if (!written.written) throw new Error(`${variant.name}: not written: ${written.reason}`);
}
