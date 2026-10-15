import { describe, expect, it } from 'vitest';

import * as registry from './index.js';
import { PSEUDO_LOCALES } from './languages.js';
import { scriptOf } from './script.js';

describe('scriptOf', () => {
  it('reads a language’s or a pseudo-locale’s script, and nothing for another tag', () => {
    expect(scriptOf('hi')).toBe('Deva');
    expect(scriptOf('zh-Hant')).toBe('Hant');
    for (const pseudo of PSEUDO_LOCALES) expect(scriptOf(pseudo.code)).toBe(pseudo.script);
    expect(scriptOf('hi-IN')).toBeUndefined();
    expect(scriptOf('xx')).toBeUndefined();
  });

  it('is exported from the registry entry point', () => {
    expect(registry.scriptOf).toBe(scriptOf);
  });
});
