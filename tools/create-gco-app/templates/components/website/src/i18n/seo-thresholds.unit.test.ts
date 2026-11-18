import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { productRoot } from '../../scripts/i18n/product-root.ts';
import { DEFAULT_SEO_THRESHOLDS } from './seo-thresholds.ts';

/** The product's `i18n/en.json`. */
function englishCatalog(): Record<string, { maxLength?: number }> {
  return JSON.parse(readFileSync(path.join(productRoot(), 'i18n/en.json'), 'utf8')) as Record<
    string,
    { maxLength?: number }
  >;
}

describe('the SEO band and the catalog agree', () => {
  const catalog = Object.entries(englishCatalog());

  it.each([
    ['title', DEFAULT_SEO_THRESHOLDS.title.maxLength],
    ['description', DEFAULT_SEO_THRESHOLDS.description.maxLength],
  ] as const)('every seo.*.%s key carries the band maximum as maxLength', (field, maxLength) => {
    const keys = catalog.filter(([key]) => key.startsWith('seo.') && key.endsWith(`.${field}`));
    expect(keys.length, `no seo.*.${field} key in i18n/en.json`).toBeGreaterThan(0);
    for (const [key, entry] of keys) expect(entry.maxLength, key).toBe(maxLength);
  });
});
