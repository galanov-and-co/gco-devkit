import type { T } from '@galanov-and-co/i18n';

/**
 * A page's title and description, authored in its co-located `_<page>.meta.ts` module as messages: each field
 * resolves its text through the page language's `t`, so the head tags are in the page's language.
 *
 * `.astro` pages cannot `export` (eslint-plugin-astro's `no-exports-from-components`), hence the sibling module.
 * A page without `title` is titled with the site's name alone.
 */
export interface PageMeta {
  title?: (t: T) => string;
  description: (t: T) => string;
}
