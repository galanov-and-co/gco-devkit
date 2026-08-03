import { describe, expect, it } from 'vitest';

import { assertOGFontCoverage, missingOGFontScripts, OG_FONT_SCRIPTS } from './font-coverage.ts';

describe('OG font coverage', () => {
  it('accepts the Latin scripts covered by the current Roboto fonts', () => {
    expect(() => assertOGFontCoverage(['en', 'de', 'pt-BR'])).not.toThrow();
    expect(missingOGFontScripts(['en', 'de', 'pt-BR'])).toEqual([]);
  });

  it('rejects a newly declared CJK locale until its script has a supplied font', () => {
    expect(missingOGFontScripts(['en', 'ja'])).toEqual(['Jpan']);
    expect(() => assertOGFontCoverage(['en', 'ja'])).toThrow('Jpan');
  });

  it('inverts when coverage is removed from a font set that otherwise covers Japanese', () => {
    const japaneseCoverage = new Set([...OG_FONT_SCRIPTS, 'Jpan']);

    expect(() => assertOGFontCoverage(['ja'], japaneseCoverage)).not.toThrow();
    expect(() => assertOGFontCoverage(['ja'], OG_FONT_SCRIPTS)).toThrow('Jpan');
  });
});
