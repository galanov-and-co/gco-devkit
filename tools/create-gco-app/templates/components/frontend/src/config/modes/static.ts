import type { ModeConfig } from './types.ts';

/**
 * Static mode fragment — the default.
 * Produces a fully static site with no server-side runtime. Deploys to Cloudflare
 * Workers Static Assets by default (an assets-only Worker); the plain static output
 * also serves from any CDN or static host (Netlify, Vercel, etc.).
 */
export const modeConfig: ModeConfig = {
  astro: {
    output: 'static',
  },
  vite: {},
};
