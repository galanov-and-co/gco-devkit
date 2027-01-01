import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defaultServerConditions } from 'vite';
import type { ViteUserConfig } from 'vitest/config';

/**
 * The project's path aliases — `@` → `src/`, `#pkg` → `package.json` — mirror
 * the `astro.config.ts` Vite `resolve.alias`. They MUST be re-declared for
 * vitest: a `src/**`-using module pulled in by a test (directly or by the
 * coverage pass) resolves `@/...` only when these aliases are present —
 * otherwise `test:unit` is red on a fresh scaffold.
 *
 * `import.meta.dirname` (Node ≥ 20.11) is this file's directory —
 * `tests/helpers/` — so `../../` is the project root. Vite normalizes the
 * `..` segments when it applies the alias. Deriving the paths this way keeps
 * the import block to a single `import type` line, with no `import-x/order`
 * group boundary for a `node:*` value import to add.
 */
const PROJECT_ALIASES = {
  '@': `${import.meta.dirname}/../../src`,
  '#pkg': `${import.meta.dirname}/../../package.json`,
  // `astro:middleware` is a VIRTUAL module supplied by the Astro build. Vite
  // cannot resolve the specifier outside one, so a test that imports
  // `src/middleware.ts` — the SSR locale-negotiation entry point — fails at
  // import analysis, before any `vi.mock` factory could run. An alias is the
  // only instrument that works here. The stub is an identity wrapper, exactly
  // as Astro's own `defineMiddleware` is, so the middleware under test is the
  // one that ships.
  'astro:middleware': `${import.meta.dirname}/astro-middleware-stub.ts`,
  // `cloudflare:workers` is a workerd built-in, which SSR mode's server `t` imports: unresolvable the same way.
  // The stub's `ASSETS` serves `public/`, so a test reaching that `t` reads the catalogs it reads deployed.
  'cloudflare:workers': `${import.meta.dirname}/cloudflare-workers-stub.ts`,
};

interface CoverageThresholds {
  branches: number;
  functions: number;
  lines: number;
  statements: number;
}

export interface WebsiteTestConfigOptions {
  include: string[];
  setupFiles?: string[];
  testTimeout?: number;
  reportsDirectory: string;
  coverageThresholds?: CoverageThresholds;
  coverageExclude?: string[];
  /**
   * Glob(s) of production code coverage MEASURES. Default `src/**\/*`. Scope
   * this to the directories that genuinely carry unit tests: a broad
   * `src/**` triggers istanbul's "uncovered coverage" pass over every file,
   * which has double-instrumented already-tested files and reported them at
   * a wrong (too-low) percentage (seen on vitest 4). The unit config narrows this to the
   * unit-tested production tree (`src/utils/**`).
   */
  coverageInclude?: string[];
}

export function createWebsiteTestConfig(options: WebsiteTestConfigOptions): ViteUserConfig {
  return {
    resolve: { alias: PROJECT_ALIASES },
    // Svelte 5 mounts client-side only when `svelte` resolves under the `browser`
    // condition. Vitest transforms a jsdom test in Vite's `client` environment, so
    // the condition sits there. `resolve.conditions`, where `svelteTesting()` puts
    // it, also reaches the Node flags of the test worker, and `msw/node` does not
    // load in a Node that resolves `browser`.
    environments: {
      client: { resolve: { conditions: ['browser', ...defaultServerConditions] } },
    },
    // `svelte()` compiles `.svelte` island imports pulled into a test; the
    // `@astrojs/svelte` integration is Astro-only and NOT a Vitest-usable Vite
    // plugin. `svelteTesting()` (from `@testing-library/svelte`) processes the
    // testing library's own Svelte code and wires per-test auto-cleanup; the
    // `browser` condition it would add is set above instead.
    plugins: [svelte(), svelteTesting({ resolveBrowser: false })],
    test: {
      environment: 'jsdom',
      include: options.include,
      globalSetup: ['./tests/setup/temp-folder.global-setup.ts'],
      setupFiles: options.setupFiles,
      coverage: {
        provider: 'istanbul',
        reporter: ['text', 'json', 'html'],
        reportsDirectory: options.reportsDirectory,
        include: options.coverageInclude ?? ['src/**/*'],
        exclude: [
          'src/**/*.test.ts',
          'src/**/*.spec.ts',
          'src/**/*.d.ts',
          // Astro components compile via the Astro compiler, not as plain JS —
          // the istanbul instrumenter cannot parse `.astro` frontmatter
          // (`import` at the top of the `---` block). They are covered by
          // integration / e2e tests, never vitest unit coverage.
          'src/**/*.astro',
          // Svelte islands compile via the Svelte compiler, not as plain JS —
          // the istanbul instrumenter cannot parse `.svelte` single-file
          // components either. They are behaviorally unit-tested via
          // @testing-library/svelte but excluded from the istanbul measure,
          // mirroring the `.astro` precedent above.
          'src/**/*.svelte',
          ...(options.coverageExclude ?? []),
        ],
        ...(options.coverageThresholds && { thresholds: options.coverageThresholds }),
      },
      testTimeout: options.testTimeout ?? 10000,
      globals: true,
    },
  };
}
