/**
 * SEO Validation Configuration
 *
 * Configure validation rules, thresholds, and patterns for SEO validation
 */

import { DEFAULT_SEO_THRESHOLDS, type SeoLengthThresholds } from '../../src/i18n/seo-thresholds.ts';

export interface SeoValidationConfig {
  /** The length band of English pages; no other language is measured (`src/i18n/seo-thresholds.ts`). */
  thresholds: SeoLengthThresholds;

  /** Patterns to detect placeholder text */
  placeholderPatterns: string[];

  /** Required meta tags */
  requiredMeta: string[];

  /** Enhanced validation options */
  enhanced: {
    /** Check for viewport meta tag */
    checkViewport: boolean;
    /** Check for structured data (JSON-LD) */
    checkStructuredData: boolean;
    /** Check image alt attributes */
    checkImageAlt: boolean;
    /** Check meta charset */
    checkCharset: boolean;
  };

  /** File processing options */
  processing: {
    /** Maximum number of files to process in parallel */
    maxConcurrency: number;
    /** Maximum file size to process (in bytes) - 0 for no limit */
    maxFileSize: number;
  };

  /** Reporting options */
  reporting: {
    /** Directory to store reports */
    outputDir: string;
    /** Whether to generate JSON reports */
    generateJson: boolean;
    /** Whether to use colored console output */
    coloredOutput: boolean;
  };
}

/**
 * Default SEO validation configuration
 */
export const defaultConfig: SeoValidationConfig = {
  thresholds: DEFAULT_SEO_THRESHOLDS,

  placeholderPatterns: [
    'untitled',
    'placeholder',
    'default title',
    'default description',
    'lorem ipsum',
    'test title',
    'test description',
    'sample',
    'example',
  ],

  requiredMeta: ['title', 'description', 'canonical'],

  enhanced: {
    checkViewport: true,
    checkStructuredData: true,
    checkImageAlt: true,
    checkCharset: true,
  },

  processing: {
    maxConcurrency: 10,
    maxFileSize: 0, // No limit for internal tool
  },

  reporting: {
    outputDir: '.seo',
    generateJson: true,
    coloredOutput: true,
  },
};

/**
 * Load configuration with optional overrides
 */
export function loadConfig(overrides?: Partial<SeoValidationConfig>): SeoValidationConfig {
  if (!overrides) {
    return defaultConfig;
  }

  return {
    ...defaultConfig,
    ...overrides,
    enhanced: { ...defaultConfig.enhanced, ...overrides.enhanced },
    processing: { ...defaultConfig.processing, ...overrides.processing },
    reporting: { ...defaultConfig.reporting, ...overrides.reporting },
  };
}
