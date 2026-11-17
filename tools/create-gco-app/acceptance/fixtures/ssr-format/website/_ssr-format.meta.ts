import type { PageMeta } from '@/utils/og-image-options.ts';

// The page's head reuses the home page's description: the fixture's own messages are its body.
export const meta = {
  description: (t) => t('seo.home.description'),
} satisfies PageMeta;
