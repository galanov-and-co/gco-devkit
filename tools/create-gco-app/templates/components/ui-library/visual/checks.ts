import type { Checks } from '@galanov-and-co/ui-checks';

/** Only types may be imported here: the build of `main` reads this file too. */
export const checks: Checks = {
  screens: 'stories',
  themes: ['light'],
  build: 'storybook-static',
  systemFonts: ['Geeza Pro'], // `fonts.css` names it first for Arabic, and `ar-XB` counts as Arabic
  serve: 'vite preview --outDir $BUILD --port $PORT --host 127.0.0.1 --strictPort',
};
