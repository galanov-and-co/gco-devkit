import { describe, expect, it } from 'vitest';

import { toClaude, toCodex } from '../src/effort.js';
import type { Effort } from '../src/types.js';

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

describe('effort', () => {
  it('maps every effort name on both vendors, xhigh included though the table does not use it', () => {
    for (const effort of EFFORTS) {
      expect(toClaude(effort)).toBe(effort);
      expect(toCodex(effort)).toBe(effort);
    }
  });

  it('refuses a name outside the scale at runtime (a caller that bypasses the type)', () => {
    expect(() => toClaude('ludicrous' as unknown as Effort)).toThrow(/unhandled Effort/);
    expect(() => toCodex('ludicrous' as unknown as Effort)).toThrow(/unhandled Effort/);
  });
});
