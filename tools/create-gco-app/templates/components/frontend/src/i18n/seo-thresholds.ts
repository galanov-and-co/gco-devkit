/**
 * Locale-aware SEO length bands.
 *
 * The validator reads the document's own `lang` and resolves it through this
 * table. Keeping the resolver here, rather than in scaffolder-rendered locale
 * data, lets devkit test the fallback behaviour without a generated project.
 */

export interface SeoLengthThresholds {
  title: { minLength: number; maxLength: number };
  description: { minLength: number; maxLength: number };
}

export interface SeoThresholdTable {
  default: SeoLengthThresholds;
  overrides: Readonly<Record<string, SeoLengthThresholds>>;
}

/** English-calibrated bands used when a locale has no project-specific override. */
export const DEFAULT_SEO_THRESHOLDS: SeoLengthThresholds = {
  title: { minLength: 30, maxLength: 60 },
  description: { minLength: 120, maxLength: 160 },
};

/** Resolve a locale's calibration, falling back to the project's default band. */
export function thresholdsFor(
  locale: string | undefined,
  table: SeoThresholdTable,
): SeoLengthThresholds {
  return locale === undefined ? table.default : (table.overrides[locale] ?? table.default);
}
