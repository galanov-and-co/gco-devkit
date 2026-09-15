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

  it('normalises Codex usage with cached input kept separate from input', () => {
    const raw: RawUsage = {
      provider: 'codex',
      model: 'gpt-5.6-sol',
      input_tokens: 200,
      cached_input_tokens: 50,
      output_tokens: 80,
    };
    expect(normalise(raw)).toEqual({
      input: 200,
      cached: 50,
      output: 80,
      model: 'gpt-5.6-sol',
    });
  });

  it('leaves usd unset — the price table belongs to the runtime, not this package', () => {
    const raw: RawUsage = {
      provider: 'codex',
      model: 'gpt-5.6-luna',
      input_tokens: 10,
      cached_input_tokens: 0,
      output_tokens: 5,
    };
    expect(normalise(raw).usd).toBeUndefined();
  });

  it('refuses an unrecognised provider tag at runtime', () => {
    const bogus = { provider: 'bogus', model: 'x', input_tokens: 1, output_tokens: 1 };
    expect(() => normalise(bogus as unknown as RawUsage)).toThrow(/unhandled provider/);
  });
});
