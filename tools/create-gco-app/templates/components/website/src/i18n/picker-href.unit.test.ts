/**
 * The picker's links: the page the reader is on, in each language.
 *
 * The serving base and the route are named in each case, so the assertions describe the rule rather than this
 * project's one page.
 */
import { describe, expect, it } from 'vitest';

import { pickerHref } from './picker-href.ts';

describe('pickerHref', () => {
  it("links a language's home from the home route", () => {
    expect(pickerHref('/', 'de', '')).toBe('/de/');
  });

  it('keeps an inner route', () => {
    expect(pickerHref('/', 'ar', 'blog/first-post/')).toBe('/ar/blog/first-post/');
  });

  it('keeps a non-root serving base', () => {
    expect(pickerHref('/main/', 'pt-BR', '')).toBe('/main/pt-BR/');
    expect(pickerHref('/main/', 'pt-BR', 'about/')).toBe('/main/pt-BR/about/');
  });
});
