import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { describe, expect, it } from 'vitest';

import { FONT_STACKS, assertFontStacks, fontStack, missingFontScripts } from './fonts.ts';
import { LOCALES } from './locales.ts';

describe('font stacks per script', () => {
  it('has a stack for every script of the language registry, so no product set is refused', () => {
    expect(missingFontScripts(LANGUAGES.map((language) => language.code))).toEqual([]);
  });

  it("passes this product's languages", () => {
    expect(() => assertFontStacks(LOCALES)).not.toThrow();
  });

  it('refuses a script with no stack, naming it', () => {
    const withoutArabic = Object.fromEntries(
      Object.entries(FONT_STACKS).filter(([script]) => script !== 'Arab'),
    );
    expect(() => assertFontStacks(['en', 'ar', 'fa'], withoutArabic)).toThrow(
      'No font stack for the script(s) Arab',
    );
  });

  it('puts the script stack first for a script that needs one, and nothing for Latin', () => {
    expect(fontStack('ar')).toMatch(/^'Geeza Pro'/);
    expect(fontStack('nqo')).toBe("'Noto Sans NKo'");
    expect(fontStack('en')).toBeUndefined();
  });
});
