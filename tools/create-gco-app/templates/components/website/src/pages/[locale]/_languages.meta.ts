import type { PageMeta } from '@/utils/og-image-options.ts';
import { siteName } from '@/utils/site.ts';

export const meta = {
  title: (t) => t('seo.languages.title', { site: siteName }),
  description: (t) => t('seo.languages.description', { site: siteName }),
} satisfies PageMeta;
