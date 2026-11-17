import { describe, expect, it } from 'vitest';

import { shown } from '../src/internal.js';

describe('shown', () => {
  it('prints a primitive as String() does', () => {
    expect(shown('value_error')).toBe('value_error');
    expect(shown(3)).toBe('3');
    expect(shown(null)).toBe('null');
    expect(shown(undefined)).toBe('undefined');
  });

  it('prints an object or array as JSON, not [object Object]', () => {
    expect(shown({ loc: ['body', 'prompt'] })).toBe('{"loc":["body","prompt"]}');
    expect(shown([1, 'two'])).toBe('[1,"two"]');
  });
});
