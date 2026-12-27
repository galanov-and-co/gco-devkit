import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { describe, expect, it } from 'vitest';

const TEMPLATE = new URL('../../templates/components/ui-library/src/fonts/assert-fonts.js', import.meta.url);
const { assertFonts } = (await import(TEMPLATE.href)) as { assertFonts: (languages: readonly string[]) => void };

describe("the UI library's fonts", () => {
  it('has fonts for every language a product can offer', () => {
    expect(() => assertFonts(LANGUAGES.map(({ code }) => code))).not.toThrow();
  });

  it('refuses a language nobody chose fonts for', () => {
    expect(() => assertFonts(['en', 'ar-EG', 'chr'])).toThrow('No font for chr');
  });
});
