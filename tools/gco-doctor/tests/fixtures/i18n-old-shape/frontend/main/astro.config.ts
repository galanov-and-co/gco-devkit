import { defineConfig } from 'astro/config';

export default defineConfig({
  i18n: {
    defaultLocale: 'de',
    locales: ['en', 'en-XA', 'de', 'es'],
    routing: { prefixDefaultLocale: true },
  },
});
