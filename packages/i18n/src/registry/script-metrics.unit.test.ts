import { describe, expect, it } from 'vitest';

import * as registry from './index.js';
import { PSEUDO_LOCALES } from './languages.js';
import { LINE_HEIGHT_FLOOR, scriptOf } from './script-metrics.js';

describe('script metrics', () => {
  it('holds every script to one line-height floor of 1.5', () => {
    expect(LINE_HEIGHT_FLOOR).toBe(1.5);
  });

  it('reads a language’s or a pseudo-locale’s script, and nothing for another tag', () => {
    expect(scriptOf('hi')).toBe('Deva');
    expect(scriptOf('zh-Hant')).toBe('Hant');
    for (const pseudo of PSEUDO_LOCALES) expect(scriptOf(pseudo.code)).toBe(pseudo.script);
    expect(scriptOf('hi-IN')).toBeUndefined();
    expect(scriptOf('xx')).toBeUndefined();
  });

  it('is exported from the registry entry point, with no per-script exception list', () => {
    expect(registry.scriptOf).toBe(scriptOf);
    expect(registry.LINE_HEIGHT_FLOOR).toBe(LINE_HEIGHT_FLOOR);
    expect(Object.keys(registry)).not.toContain('TIGHT_LEADING_SCRIPTS');
    expect(Object.keys(registry)).not.toContain('isTallScript');
  });
});
