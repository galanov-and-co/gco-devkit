import type { ModeConfig } from './types.ts';

/**
 * Static mode fragment — platform-agnostic default.
 * Produces a fully static site with no server-side runtime.
 * Compatible with any static hosting (Cloudflare Pages, Netlify, Vercel, etc.).
 */
export const modeConfig: ModeConfig = {
  astro: {
    output: 'static',
  },
  vite: {},
};
