/**
 * What each mode leaves out of its type check and lint, written into `tsconfig.json`'s `exclude`.
 *
 * `tsconfig.json` includes every source file, and typed ESLint (`projectService`), `astro check` and `svelte-check`
 * read its program. SSR mode's config fragment imports `@astrojs/cloudflare`, whose types pull in wrangler, miniflare
 * and the Cloudflare API SDK; static mode does not install the adapter, so it excludes that file rather than resolve
 * or suppress the import. `eslint.config.js` ignores the same list, since a typed lint of a file outside the program
 * fails. The file is imported only by `src/config/frontend-mode.ts` in SSR mode, so the exclusion holds.
 *
 * Imports nothing: `eslint.config.js` and devkit's parity tests load it.
 */

/** Component-relative sources only SSR mode builds. */
export const SSR_ONLY_SOURCES: readonly string[] = ['src/config/modes/ssr-workers.ts'];

const EXCLUDE = /("exclude"\s*:\s*)\[([^\]]*)\]/;

/**
 * `tsconfig.json`'s text with `exclude` holding SSR_ONLY_SOURCES in static mode and not in SSR mode. Other entries
 * are kept, in order. Throws when the file has no `exclude` array, rather than guess where to write one.
 */
export function withModeExclude(tsconfig: string, mode: 'static' | 'ssr'): string {
  const match = EXCLUDE.exec(tsconfig);
  if (!match) {
    throw new Error(
      `tsconfig.json has no "exclude" array, so the mode switch cannot write the sources ${mode} mode leaves out ` +
        `of its type check. Add "exclude": ["dist"] and run the switch again.`,
    );
  }
  const entries = JSON.parse(`[${match[2]!.replace(/,\s*$/, '')}]`) as string[];
  const kept = entries.filter((entry) => !SSR_ONLY_SOURCES.includes(entry));
  const exclude = mode === 'static' ? [...kept, ...SSR_ONLY_SOURCES] : kept;
  return tsconfig.replace(
    EXCLUDE,
    (_, key: string) => `${key}[${exclude.map((e) => JSON.stringify(e)).join(', ')}]`,
  );
}
