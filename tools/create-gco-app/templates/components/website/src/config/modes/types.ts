import type { AstroUserConfig, ViteUserConfig } from 'astro';

/**
 * A mode fragment that configures Astro and Vite for a specific deployment target.
 * The active mode is determined by the re-export in `src/config/frontend-mode.ts`.
 *
 * - `static` mode: output: 'static', no adapter — platform-agnostic default
 * - `ssr-workers` mode: Cloudflare Workers adapter, output: 'server'
 */
export interface ModeConfig {
  /** Astro-level config fields spread into `defineConfig()`. */
  astro: Pick<AstroUserConfig, 'adapter' | 'output' | 'session'>;
  /** Vite-level config merged into the vite block via `mergeConfig`. */
  vite: ViteUserConfig;
}
