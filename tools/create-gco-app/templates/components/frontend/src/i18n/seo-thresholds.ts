/**
 * The SEO length band, checked on English pages only (decisions.md PD-29). Every other language's title and
 * description are translations of the English ones, held to the same band by the `maxLength` each `seo.*` key
 * carries in `i18n/en.json`, which the translator and `gco-i18n check` enforce. A test holds the two together.
 */

export interface SeoLengthThresholds {
  title: { minLength: number; maxLength: number };
  description: { minLength: number; maxLength: number };
}

/** The language whose pages the SEO validator measures. */
export const SEO_LENGTH_LANGUAGE = 'en';

/** The English band. */
export const DEFAULT_SEO_THRESHOLDS: SeoLengthThresholds = {
  title: { minLength: 30, maxLength: 60 },
  description: { minLength: 120, maxLength: 160 },
};
