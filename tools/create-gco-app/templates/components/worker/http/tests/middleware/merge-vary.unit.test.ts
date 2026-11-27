import { describe, expect, it } from 'vitest';

import { mergeVary } from '@/middleware/merge-vary';

describe('mergeVary', () => {
  it('keeps every header name once, the first spelling and order, over any number of values', () => {
    expect(mergeVary('Accept-Language, Cookie', 'origin, cookie', 'Accept-Encoding')).toBe(
      'Accept-Language, Cookie, origin, Accept-Encoding',
    );
  });

  it('answers * when any value is *, since the response then varies on everything', () => {
    expect(mergeVary('Accept-Language, Cookie', '*')).toBe('*');
  });

  it('skips absent and empty values', () => {
    expect(mergeVary(null, ' , ', 'Origin', undefined)).toBe('Origin');
    expect(mergeVary(null)).toBe('');
  });
});
