import type { PageMeta } from '@/utils/og-image-options.ts';

export const meta = {
  title: (t) => t('error.not_found'),
  description: (t) => t('error.not_found'),
} satisfies PageMeta;
