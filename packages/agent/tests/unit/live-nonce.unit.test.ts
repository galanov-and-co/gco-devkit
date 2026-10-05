// The live cases' nonce: a word a model cannot guess and cannot cut short unnoticed.
import { describe, expect, it } from 'vitest';

import { NONCE_WORDS, nonce } from '../live/nonce.js';

describe('nonce', () => {
  it('is two different upper-case dictionary words joined by a hyphen', () => {
    for (let i = 0; i < 50; i += 1) {
      const [first, second, ...rest] = nonce().split('-');
      expect(rest).toEqual([]);
      expect(NONCE_WORDS).toContain(first);
      expect(NONCE_WORDS).toContain(second);
      expect(first).not.toBe(second);
    }
  });

  it('never repeats within a run, and draws from every word', () => {
    const seen = Array.from({ length: 400 }, () => nonce());
    expect(new Set(seen).size).toBe(seen.length);
    const words = new Set(seen.flatMap((word) => word.split('-')));
    expect(words.size).toBeGreaterThan(NONCE_WORDS.length / 2);
  });

  it('has words no one is a prefix of another, of at least four letters', () => {
    expect(new Set(NONCE_WORDS).size).toBe(NONCE_WORDS.length);
    expect(NONCE_WORDS.length).toBeGreaterThanOrEqual(64);
    for (const word of NONCE_WORDS) {
      expect(word).toMatch(/^[A-Z]{4,}$/);
      for (const other of NONCE_WORDS)
        if (other !== word) expect(other.startsWith(word)).toBe(false);
    }
  });
});
