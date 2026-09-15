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

/** Codex's own usage shape (the app-server's turn-completed usage). */
export interface CodexUsage {
  provider: 'codex';
  model: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
}

export type RawUsage = ClaudeUsage | CodexUsage;

function assertNever(value: never): never {
  throw new Error(`usage.ts: unhandled provider in raw usage "${JSON.stringify(value)}"`);
}

/**
 * Normalise a vendor's raw usage into the one shape every AI action in the
 * portfolio reports (RFC §20, §27). Claude's cache **writes**
 * (`cache_creation_input_tokens`) count as input, per the design doc — only
 * cache **reads** (`cache_read_input_tokens`) are the `cached` figure.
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
        input: raw.input_tokens,
        cached: raw.cached_input_tokens,
        output: raw.output_tokens,
        model: raw.model,
      };
    default:
      return assertNever(raw);
  }
}
