/**
 * Locale resolution — device preference → a locale the app actually ships.
 *
 * The contract is `portfolio/rules/i18n.md` §1: resolve an unsupported tag by REGION
 * FALLBACK first, then to `defaultLocale` (`de-CH` → `de` → `en`). Falling
 * straight to the default instead would serve English to a Swiss-German device
 * whose language the app ships — the failure nobody reports, because the app is
 * merely in the wrong language rather than broken.
 *
 * Truncation generalises the rule to any tag depth (`zh-Hans-CN` → `zh-Hans` →
 * `zh`), which is the same operation BCP 47 calls "lookup" fallback.
 *
 * Matching is case-insensitive because a device may report a tag in any casing,
 * while the manifest is canonically spelled (`pt-BR`, never `pt-br`). The value
 * RETURNED is always the supported list's spelling, so callers never have to
 * re-canonicalize.
 */

/** Case-insensitive lookup returning the supported list's own spelling. */
function findSupported(tag: string, supported: readonly string[]): string | undefined {
  const needle = tag.toLowerCase();
  return supported.find((candidate) => candidate.toLowerCase() === needle);
}

/**
 * Pick the locale to render in.
 *
 * @param preferred - The device's language tags, most-preferred first (on
 *   mobile: `getLocales().map((l) => l.languageTag)`).
 * @param supported - The locales the app ships, from `.gco.spec.json`.
 * @param defaultLocale - The manifest's `defaultLocale`.
 */
export function resolveLocale(
  preferred: readonly string[],
  supported: readonly string[],
  defaultLocale: string,
): string {
  for (const tag of preferred) {
    // Walk the tag from most to least specific: `zh-Hans-CN`, `zh-Hans`, `zh`.
    let candidate = tag;
    for (;;) {
      const match = findSupported(candidate, supported);
      if (match) return match;
      const cut = candidate.lastIndexOf('-');
      if (cut === -1) break;
      candidate = candidate.slice(0, cut);
    }
  }
  return defaultLocale;
}
