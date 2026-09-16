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
 * reads).
 *
 * Whether it also includes `cacheWriteInputTokens` was Phase 2 probe (a)'s
 * open question. **Measured, 2026-09-16**, eight real turns (probe (b)'s
 * Codex family at n = 2,000 / 8,000 / 15,000 / 110,000, default and raised,
 * codex-cli 0.153.4 on a ChatGPT subscription): `cacheWriteInputTokens` came
 * back **0 on every one of them**, including a turn that read only 9,984
 * cached tokens out of 23,503 input and must therefore have written cache.
 * So the field is not populated on this path at all, the question has no
 * observable answer, and — more to the point — `normalise()`'s
 * `+ cacheWriteInputTokens` term is provably a no-op here either way.
 *
 * One structural fact did come out of the same run:
 * `totalTokens === inputTokens + outputTokens` held **exactly** on all eight
 * turns. `inputTokens` is therefore the turn's complete input count, so a
 * non-zero `cacheWriteInputTokens` would have to sit *inside* it — and
 * `normalise()` would then double-count it. Left as it is rather than
 * corrected on that inference, because the correction would be unobservable
 * today and the phase's own trigger ("record the raw breakdown of a
 * cache-write turn") never fired. A future probe run that sees
 * `cacheWriteInputTokens > 0` settles it in one reading: if the identity
 * above still holds on that turn, drop the term.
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
 * back out before the cache writes are added in — see what was measured
 * about that last term on `CodexUsage` above). Only cache **reads** are
 * `usage.cached`.
 * `usd` is left unset here: Codex's price table belongs to the runtime's
 * `policy.yaml`, not this package (phase-1-llm-foundation.md step 6).
 *
 * **Documented absent, not overlooked** (gco-devkit#403, Phase 2 step 2.2):
 * neither `thread/tokenUsage/updated` nor `turn/completed` — the two
 * notifications this backend already listens on — carries a cost field;
 * `TokenUsageBreakdown` (`backends/codex.ts`) has none. A per-turn USD figure
 * does exist on the protocol, but behind a *separate* RPC this package never
 * calls: `account/usage/read` (`GetAccountTokenUsageParams { threadId }` →
 * `GetAccountTokenUsageResponse.threadUsage.estimatedUsageUsdMicros`, a
 * `bigint | null` in micro-USD; verified against the protocol generated from
 * codex-cli 0.153.4 via `codex app-server generate-ts --experimental`).
 * Wiring it would add a second round trip after every turn for a value the
 * response itself calls "estimated," which is outside this phase's scope —
 * left as a residual rather than invented here.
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
