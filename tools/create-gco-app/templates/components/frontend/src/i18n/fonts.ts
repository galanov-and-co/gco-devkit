import { localeScript } from './document-locale.ts';

/**
 * The font families a page in each ISO 15924 script asks for, before the generic stack in `global.css`
 * (`--font-script`). One entry per script of the language registry, so a language added to the product set
 * never renders in a font chosen by accident: `assertFontStacks` refuses a build whose languages write in a
 * script with no entry.
 *
 * Most scripts are covered by the fonts the operating systems ship, named here in order (Apple, Microsoft,
 * Android and Linux's Noto). The four scripts no desktop system covers reliably (N'Ko, Ol Chiki, Tifinagh,
 * Meitei Mayek; scaffolder-audit G11) load a self-hosted Noto subset, which `BaseLayout.astro` links on a page
 * in that script only (`./self-hosted-fonts.ts`).
 */
/* eslint-disable local/no-hardcoded-user-string -- font family names, never shown to a reader */
export const FONT_STACKS: Readonly<Record<string, readonly string[]>> = {
  Latn: [],
  Cyrl: [],
  Grek: [],
  Arab: ['Geeza Pro', 'Segoe UI', 'Noto Naskh Arabic', 'Noto Sans Arabic', 'Tahoma'],
  Armn: ['Mshtakan', 'Segoe UI', 'Noto Sans Armenian'],
  Beng: ['Kohinoor Bangla', 'Nirmala UI', 'Noto Sans Bengali'],
  Cans: ['Euphemia UCAS', 'Gadugi', 'Noto Sans Canadian Aboriginal'],
  Cher: ['Plantagenet Cherokee', 'Gadugi', 'Noto Sans Cherokee'],
  Deva: ['Kohinoor Devanagari', 'Nirmala UI', 'Noto Sans Devanagari'],
  Ethi: ['Kefa', 'Ebrima', 'Nyala', 'Noto Sans Ethiopic'],
  Geor: ['Helvetica Neue', 'Segoe UI', 'Noto Sans Georgian'],
  Gujr: ['Gujarati Sangam MN', 'Nirmala UI', 'Noto Sans Gujarati'],
  Guru: ['Gurmukhi MN', 'Nirmala UI', 'Noto Sans Gurmukhi'],
  Hans: ['PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Noto Sans SC'],
  Hant: ['PingFang TC', 'Microsoft JhengHei', 'Noto Sans CJK TC', 'Noto Sans TC'],
  Hebr: ['Arial Hebrew', 'Segoe UI', 'Noto Sans Hebrew'],
  Jpan: ['Hiragino Sans', 'Yu Gothic', 'Meiryo', 'Noto Sans CJK JP', 'Noto Sans JP'],
  Khmr: ['Khmer Sangam MN', 'Leelawadee UI', 'Noto Sans Khmer'],
  Knda: ['Kannada Sangam MN', 'Nirmala UI', 'Noto Sans Kannada'],
  Kore: ['Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans CJK KR', 'Noto Sans KR'],
  Laoo: ['Lao Sangam MN', 'Leelawadee UI', 'Noto Sans Lao'],
  Mlym: ['Malayalam Sangam MN', 'Nirmala UI', 'Noto Sans Malayalam'],
  Mtei: ['Noto Sans Meetei Mayek'],
  Mymr: ['Myanmar Sangam MN', 'Myanmar Text', 'Noto Sans Myanmar'],
  Nkoo: ['Noto Sans NKo'],
  Olck: ['Noto Sans Ol Chiki'],
  Orya: ['Oriya Sangam MN', 'Nirmala UI', 'Noto Sans Oriya'],
  Sinh: ['Sinhala Sangam MN', 'Nirmala UI', 'Noto Sans Sinhala'],
  Taml: ['Tamil Sangam MN', 'Nirmala UI', 'Noto Sans Tamil'],
  Telu: ['Telugu Sangam MN', 'Nirmala UI', 'Noto Sans Telugu'],
  Tfng: ['Noto Sans Tifinagh'],
  Thaa: ['Noto Sans Thaana', 'MV Boli'],
  Thai: ['Thonburi', 'Leelawadee UI', 'Noto Sans Thai'],
  Tibt: ['Kailasa', 'Microsoft Himalaya', 'Noto Serif Tibetan'],
};
/* eslint-enable local/no-hardcoded-user-string */

/** The scripts of `locales` that have no entry in `stacks`; a tag with no known script counts as `Zzzz`. */
export function missingFontScripts(
  locales: readonly string[],
  stacks: Readonly<Record<string, readonly string[]>> = FONT_STACKS,
): string[] {
  const scripts = locales.map((locale) => localeScript(locale) ?? 'Zzzz');
  return [...new Set(scripts.filter((script) => !Object.hasOwn(stacks, script)))];
}

/** Refuse the build when a language writes in a script with no font stack. */
export function assertFontStacks(
  locales: readonly string[],
  stacks: Readonly<Record<string, readonly string[]>> = FONT_STACKS,
): void {
  const missing = missingFontScripts(locales, stacks);
  if (missing.length > 0) {
    throw new Error(
      `No font stack for the script(s) ${missing.join(', ')}: add each to FONT_STACKS in src/i18n/fonts.ts.`,
    );
  }
}

/** The `font-family` value a page in `locale` puts first, or `undefined` for the generic stack alone. */
export function fontStack(locale: string): string | undefined {
  const families = FONT_STACKS[localeScript(locale) ?? ''] ?? [];
  return families.length === 0 ? undefined : families.map((family) => `'${family}'`).join(', ');
}
