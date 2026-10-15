import { describe, expect, it } from 'vitest';

import * as registry from './index.js';
import { LANGUAGES, PSEUDO_LOCALES } from './languages.js';
import { LINE_HEIGHT_FLOOR, TIGHT_LEADING_SCRIPTS, isTallScript, scriptOf } from './script-metrics.js';

describe('script metrics', () => {
  it('lists exactly the scripts step 17.17 measured whole at tight leading', () => {
    expect(TIGHT_LEADING_SCRIPTS).toEqual(['Latn', 'Cyrl', 'Arab', 'Jpan', 'Kore', 'Hans', 'Hant']);
    expect(Object.isFrozen(TIGHT_LEADING_SCRIPTS)).toBe(true);
    expect(LINE_HEIGHT_FLOOR).toBe(1.5);
  });

  it('counts the scripts measured cut, and every unmeasured one, as tall', () => {
    expect(isTallScript('Deva')).toBe(true);
    expect(isTallScript('Thai')).toBe(true);
    expect(isTallScript('Mymr')).toBe(true);
    expect(isTallScript(undefined)).toBe(true);
    expect(isTallScript('Zzzz')).toBe(true);
    for (const script of TIGHT_LEADING_SCRIPTS) expect(isTallScript(script), script).toBe(false);
  });

  it('names only scripts the registry writes a language in', () => {
    const written = new Set(LANGUAGES.map((language) => language.script));
    expect(TIGHT_LEADING_SCRIPTS.filter((script) => !written.has(script))).toEqual([]);
  });

  it('splits the registry: tall languages exist, and hi and th are among them', () => {
    const tall = LANGUAGES.filter((language) => isTallScript(language.script)).map((language) => language.code);
    expect(tall).toEqual(expect.arrayContaining(['hi', 'th']));
    expect(tall).not.toContain('en');
    expect(tall.length).toBeLessThan(LANGUAGES.length);
  });

  it('reads a language’s or a pseudo-locale’s script, and nothing for another tag', () => {
    expect(scriptOf('hi')).toBe('Deva');
    expect(scriptOf('zh-Hant')).toBe('Hant');
    for (const pseudo of PSEUDO_LOCALES) expect(scriptOf(pseudo.code)).toBe(pseudo.script);
    expect(scriptOf('hi-IN')).toBeUndefined();
    expect(scriptOf('xx')).toBeUndefined();
  });

  it('is exported from the registry entry point', () => {
    expect(registry.TIGHT_LEADING_SCRIPTS).toBe(TIGHT_LEADING_SCRIPTS);
    expect(registry.isTallScript).toBe(isTallScript);
    expect(registry.scriptOf).toBe(scriptOf);
    expect(registry.LINE_HEIGHT_FLOOR).toBe(LINE_HEIGHT_FLOOR);
  });
});
