import { describe, expect, it } from 'vitest';

import { normalise, type RawUsage } from '../src/usage.js';

describe('normalise', () => {
  it('counts Claude cache writes as input, and cache reads as cached', () => {
    const raw: RawUsage = {
      provider: 'claude',
      model: 'opus',
      input_tokens: 100,
      cache_creation_input_tokens: 40,
      cache_read_input_tokens: 25,
      output_tokens: 60,
    };
    expect(normalise(raw)).toEqual({
      input: 140, // 100 + 40 cache-write
      cached: 25,
      output: 60,
      model: 'opus',
    });
  });

  it('subtracts Codex cached reads out of inputTokens and adds cache writes back in', () => {
    // Codex's inputTokens already includes cachedInputTokens (OpenAI convention),
    // so `input` must back the cached reads out before adding the cache writes —
    // otherwise a cache hit would inflate `input` instead of showing up as `cached`.
    const raw: RawUsage = {
      provider: 'codex',
      model: 'gpt-5.6-sol',
      totalTokens: 400,
      inputTokens: 200, // already includes the 50 cached below
      cachedInputTokens: 50,
      cacheWriteInputTokens: 10,
      outputTokens: 80,
      reasoningOutputTokens: 20,
    };
    expect(normalise(raw)).toEqual({
      input: 160, // 200 - 50 + 10
      cached: 50,
      output: 80,
      model: 'gpt-5.6-sol',
    });
  });

  it('normalises Codex usage with no cache activity at all', () => {
    const raw: RawUsage = {
      provider: 'codex',
      model: 'gpt-5.6-luna',
      totalTokens: 15,
      inputTokens: 10,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 5,
      reasoningOutputTokens: 0,
    };
    expect(normalise(raw)).toEqual({
      input: 10,
      cached: 0,
      output: 5,
      model: 'gpt-5.6-luna',
    });
  });

  it('leaves usd unset — the price table belongs to the runtime, not this package', () => {
    const raw: RawUsage = {
      provider: 'codex',
      model: 'gpt-5.6-luna',
      totalTokens: 15,
      inputTokens: 10,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 5,
      reasoningOutputTokens: 0,
    };
    expect(normalise(raw).usd).toBeUndefined();
  });

  it('refuses an unrecognised provider tag at runtime', () => {
    const bogus = { provider: 'bogus', model: 'x', input_tokens: 1, output_tokens: 1 };
    expect(() => normalise(bogus as unknown as RawUsage)).toThrow(/unhandled provider/);
  });
});
