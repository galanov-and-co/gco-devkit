import type { PageMeta } from '@/utils/og-image-options.ts';

// No `title`: the home page is titled with the site's name alone.
export const meta = {
  description: (t) => t('seo.home.description'),
} satisfies PageMeta;
