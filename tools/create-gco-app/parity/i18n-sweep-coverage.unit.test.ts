/**
 * The pseudo-locale sweep's coverage judgement, without a browser.
 *
 * The sweep (`templates/root/e2e/i18n-sweep.e2e.test.ts`) is a Playwright spec that runs against a product's
 * stack, which devkit does not have; what it reports is decided by `uncovered`, which imports nothing. It is
 * tested here, in `parity/`, the home of a devkit test that imports a template module
 * (`scripts/template-unit-tests.ts`): a test beside the helper would ship into every product's `e2e/`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { uncovered } from '../templates/root/e2e/helpers/i18n-sweep-coverage.js';
import type { Locus } from '../templates/root/e2e/helpers/i18n-sweep-coverage.js';

const TOKEN = '__PLACEHOLDER_SITE_DESCRIPTION__';
const meta = (value: string): Locus => ({ kind: 'meta', where: 'meta description', value });
const reported = (...loci: Locus[]): string[] => uncovered(loci, 'Demo');

describe('uncovered', () => {
  it('accepts pseudo-localized copy and the site name', () => {
    expect(reported(meta('\u2063\u2063[Ŕéåð Ðémö one]'), meta('\u2063\u2063\u200f\u202eRead \u202cDemo\u200f'), meta('Demo'))).toEqual([]);
  });

  it('accepts a description that is exactly the unreplaced scaffold token, in a meta and in the JSON-LD', () => {
    expect(reported(meta(TOKEN), { kind: 'json-ld', where: 'json-ld $.description', value: TOKEN })).toEqual([]);
  });

  it('refuses the token with any other text around it', () => {
    for (const value of [`${TOKEN} and more`, `About ${TOKEN}`, `${TOKEN}${TOKEN}`, ` ${TOKEN}`, '__placeholder_site_description__']) {
      expect(reported(meta(value)), value).toEqual([`meta description: ${JSON.stringify(value)}`]);
    }
  });

  it('refuses every other scaffold token: the exemption is the description token alone', () => {
    for (const value of ['__PLACEHOLDER_THEME_COLOR__', '__PLACEHOLDER_SITE_NAME__', '__PLACEHOLDER_DESCRIPTION__', '__PLACEHOLDER_SITE_DESCRIPTION_LONG__']) {
      expect(reported(meta(value)), value).toEqual([`meta description: ${JSON.stringify(value)}`]);
      expect(reported({ kind: 'json-ld', where: 'json-ld $.description', value }), value).toHaveLength(1);
    }
  });

  it('writes its invisible characters as escapes: the helper ships into every product', () => {
    const helper = fileURLToPath(new URL('../templates/root/e2e/helpers/i18n-sweep-coverage.ts', import.meta.url));
    // Zero-width and joiner characters, directional marks, embeddings and isolates, the invisible operators, the
    // soft hyphen and the byte-order mark; a dash, a curly quote or an ellipsis is visible and is not one of them.
    const invisible = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
    for (const character of ['\u2063', '\u200f', '\u202e']) expect(invisible.test(character), character.codePointAt(0)?.toString(16)).toBe(true);
    for (const character of ['\u2014', '\u2019', '\u2026']) expect(invisible.test(character), character).toBe(false);
    expect(invisible.exec(readFileSync(helper, 'utf8'))).toBeNull();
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
