import type { AstroIntegration } from 'astro';

/**
 * Refuses a resolved Astro config whose `i18n` declares a `fallback`. `sync`'s `astro-i18n.ts` declares none: a
 * page missing in a language is a 404. A fallback, however it gets into the config, serves English text under
 * another language's URL and `lang`.
 */
export function assertNoFallback(i18n: { fallback?: Record<string, string> } | undefined): void {
  const fallback = Object.keys(i18n?.fallback ?? {});
  if (fallback.length > 0) {
    throw new Error(
      `astro.config.ts: i18n.fallback is not allowed (${fallback.join(', ')}); a missing page is a 404, never English.`,
    );
  }
}

/** The integration that runs `assertNoFallback` on the config Astro resolved. */
export function noI18nFallback(): AstroIntegration {
  return {
    name: 'no-i18n-fallback',
    hooks: {
      'astro:config:done': ({ config }) => {
        assertNoFallback(config.i18n);
      },
    },
  };
}
