/**
 * The pseudo-locale sweep's coverage judgement, without a browser.
 *
 * The sweep (`templates/root/e2e/i18n-sweep.e2e.test.ts`) is a Playwright spec that runs against a product's
 * stack, which devkit does not have; what it reports is decided by `uncovered`, which imports nothing. It is
 * tested here, in `parity/`, the home of a devkit test that imports a template module
 * (`scripts/template-unit-tests.ts`): a test beside the helper would ship into every product's `e2e/`.
 */
import { describe, expect, it } from 'vitest';

import { uncovered } from '../templates/root/e2e/helpers/i18n-sweep-coverage.js';
import type { Locus } from '../templates/root/e2e/helpers/i18n-sweep-coverage.js';

const TOKEN = '__PLACEHOLDER_SITE_DESCRIPTION__';
const meta = (value: string): Locus => ({ kind: 'meta', where: 'meta description', value });
const reported = (...loci: Locus[]): string[] => uncovered(loci, 'Demo');

describe('uncovered', () => {
  it('accepts pseudo-localized copy and the site name', () => {
    expect(reported(meta('⁣⁣[Ŕéåð Ðémö one]'), meta('⁣⁣‏‮Read ‬Demo‏'), meta('Demo'))).toEqual([]);
  });

  it('accepts a description that is exactly the unreplaced scaffold token, in a meta and in the JSON-LD', () => {
    expect(reported(meta(TOKEN), { kind: 'json-ld', where: 'json-ld $.description', value: TOKEN })).toEqual([]);
  });

  it('refuses the token with any other text around it', () => {
    for (const value of [`${TOKEN} and more`, `About ${TOKEN}`, `${TOKEN}${TOKEN}`, ` ${TOKEN}`, '__placeholder_site_description__']) {
      expect(reported(meta(value)), value).toEqual([`meta description: ${JSON.stringify(value)}`]);
    }
  });

  it('refuses the token anywhere a reader sees it', () => {
    for (const kind of ['text', 'attribute', 'title'] as const) {
      expect(reported({ kind, where: kind, value: TOKEN }), kind).toHaveLength(1);
    }
  });

  it('refuses a written description the pseudo-locales hold in English: the token replaced, "translate": false kept', () => {
    const value = 'Recipes for a small kitchen.';
    expect(reported(meta(value))).toEqual([`meta description: ${JSON.stringify(value)}`]);
  });
});
