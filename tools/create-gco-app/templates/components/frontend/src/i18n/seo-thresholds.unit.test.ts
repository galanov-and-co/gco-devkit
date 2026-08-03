import { describe, expect, it } from 'vitest';

import { DEFAULT_SEO_THRESHOLDS, thresholdsFor, type SeoThresholdTable } from './seo-thresholds.ts';

const table: SeoThresholdTable = {
  default: DEFAULT_SEO_THRESHOLDS,
  overrides: {
    de: {
      title: { minLength: 35, maxLength: 70 },
      description: { minLength: 135, maxLength: 180 },
    },
  },
};

describe('thresholdsFor', () => {
  it('uses the default locale calibration', () => {
    expect(thresholdsFor('en', table)).toEqual(DEFAULT_SEO_THRESHOLDS);
  });

  it('uses an explicit locale override', () => {
    expect(thresholdsFor('de', table).title).toEqual({ minLength: 35, maxLength: 70 });
  });

  it('falls back for an unknown or absent document language', () => {
    expect(thresholdsFor('fr', table)).toEqual(DEFAULT_SEO_THRESHOLDS);
    expect(thresholdsFor(undefined, table)).toEqual(DEFAULT_SEO_THRESHOLDS);
  });
});
