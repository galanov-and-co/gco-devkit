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
  const bands = {
    title: DEFAULT_SEO_THRESHOLDS.title.maxLength,
    description: DEFAULT_SEO_THRESHOLDS.description.maxLength,
  };

  it('gives every seo.*.title and seo.*.description key its band maximum as maxLength', () => {
    // A page with no `title` in its meta is titled with the site's name alone, so a catalog may hold no title key;
    // the home page's description is always there, so the check is never empty.
    const keys = catalog.flatMap(([key, entry]) => {
      const field = Object.keys(bands).find(
        (name) => key.startsWith('seo.') && key.endsWith(`.${name}`),
      );
      return field === undefined ? [] : [{ key, field: field as keyof typeof bands, entry }];
    });
    expect(
      keys.map(({ key }) => key),
      'the seo.* keys checked',
    ).toContain('seo.home.description');
    for (const { key, field, entry } of keys) expect(entry.maxLength, key).toBe(bands[field]);
  });
});
