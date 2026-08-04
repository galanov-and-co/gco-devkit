/**
 * Choose a declared locale for a request at the component root.
 *
 * This deliberately uses `Intl.getCanonicalLocales`, the same runtime primitive
 * the scaffolder uses when it validates manifest tags.  `@galanov-and-co/i18n`
 * has a separate, string-only canonicalizer; reconcile that third definition
 * when the frontend can take the published package as a dependency.
 */
export interface LocaleNegotiationInput {
  cookie?: string | null;
  header?: string | null;
  locales: readonly string[];
  defaultLocale: string;
}

function canonicalize(tag: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

function declaredLocale(tag: string, locales: readonly string[]): string | undefined {
  const canonical = canonicalize(tag);
  if (canonical === undefined) return undefined;

  const exact = locales.find((locale) => canonicalize(locale) === canonical);
  if (exact !== undefined) return exact;

  const language = canonical.split('-')[0];
  return locales.find((locale) => canonicalize(locale)?.split('-')[0] === language);
}

interface LanguageRange {
  tag: string;
  quality: number;
  position: number;
}

function languageRanges(header: string): LanguageRange[] {
  return header
    .split(',')
    .map((part, position) => {
      const [rawTag, ...parameters] = part.trim().split(';');
      const tag = rawTag?.trim();
      if (tag === undefined || tag === '' || tag === '*') return undefined;

      const qParameter = parameters.find((parameter) => parameter.trim().startsWith('q='));
      const rawQuality = qParameter?.trim().slice(2);
      const quality = rawQuality === undefined ? 1 : Number(rawQuality);
      if (!Number.isFinite(quality) || quality < 0 || quality > 1) return undefined;

      return { tag, quality, position };
    })
    .filter((range): range is LanguageRange => range !== undefined && range.quality > 0)
    .sort((left, right) => right.quality - left.quality || left.position - right.position);
}

/**
 * Select a locale with a permanent stored preference ahead of Accept-Language.
 * Unsupported, malformed and wildcard values never escape the declared list.
 */
export function negotiateLocale({
  cookie,
  header,
  locales,
  defaultLocale,
}: LocaleNegotiationInput): string {
  const preferred =
    cookie === null || cookie === undefined ? undefined : declaredLocale(cookie, locales);
  if (preferred !== undefined) return preferred;

  if (header !== null && header !== undefined) {
    for (const { tag } of languageRanges(header)) {
      const locale = declaredLocale(tag, locales);
      if (locale !== undefined) return locale;
    }
  }

  return defaultLocale;
}
