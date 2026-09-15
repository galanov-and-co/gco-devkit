import { describe, expect, it } from 'vitest';

import { prompt } from '../src/prompt.js';
import type { PromptArgs } from '../src/types.js';

describe('prompt (Phase 1 stub)', () => {
  it('refuses at once with "no backend" — Phase 2 replaces this', () => {
    const args: PromptArgs = {
      provider: 'claude',
      model: 'opus',
      effort: 'low',
      input: 'hello',
    };
    expect(() => prompt(args)).toThrow(/no backend/);
  });
});
