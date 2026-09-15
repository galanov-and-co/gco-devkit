import type { Usage } from './types.js';

/** Claude's own usage shape (the Agent SDK's `done` event). */
export interface ClaudeUsage {
  provider: 'claude';
  model: string;
  input_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
}

/**
 * Codex's own usage shape — `v2/TokenUsageBreakdown` from the app-server
 * protocol (verified against installed codex-cli 0.153.4 via
 * `codex app-server generate-ts --experimental`), camelCase per the
 * protocol, not this package's `snake_case` convention for Claude.
 * `inputTokens` follows the OpenAI convention: it already **includes**
 * `cachedInputTokens` (unlike Claude's `input_tokens`, which excludes cache
 * reads). Whether it also already includes `cacheWriteInputTokens` is not
 * established — see the note on `normalise()` below and Issues Encountered
 * in the Phase 1 completion report; Phase 2's integration probes confirm it
 * against the real binary.
 */
export interface CodexUsage {
  provider: 'codex';
  model: string;
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export type RawUsage = ClaudeUsage | CodexUsage;

function assertNever(value: never): never {
  throw new Error(`usage.ts: unhandled provider in raw usage "${JSON.stringify(value)}"`);
}

/**
 * Normalise a vendor's raw usage into the one shape every AI action in the
 * portfolio reports (RFC §20, §27). `usage.input` means the same thing on
 * both vendors: **uncached** input, with cache **writes** included — so on
 * Claude it is `input_tokens + cache_creation_input_tokens`, and on Codex it
 * is `inputTokens - cachedInputTokens + cacheWriteInputTokens` (Codex's
 * `inputTokens` already contains the cached reads, so they are subtracted
 * back out before the cache writes are added in — see the assumption noted
 * on `CodexUsage` above). Only cache **reads** are `usage.cached`.
 * `usd` is left unset here: Codex's price table belongs to the runtime's
 * `policy.yaml`, not this package (phase-1-llm-foundation.md step 6).
 */
export function normalise(raw: RawUsage): Usage {
  switch (raw.provider) {
    case 'claude':
      return {
        input: raw.input_tokens + raw.cache_creation_input_tokens,
        cached: raw.cache_read_input_tokens,
        output: raw.output_tokens,
        model: raw.model,
      };
    case 'codex':
      return {
        input: raw.inputTokens - raw.cachedInputTokens + raw.cacheWriteInputTokens,
        cached: raw.cachedInputTokens,
        output: raw.outputTokens,
        model: raw.model,
      };
    default:
      return assertNever(raw);
  }
}
