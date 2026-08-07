import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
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
 * the import block to a single `import type` line: a `node:*` value import
 * here would cross an `import/order` newline group, which the pinned
 * eslint-plugin-import mishandles under ESLint 10.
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
};

interface CoverageThresholds {
  branches: number;
  functions: number;
  lines: number;
  statements: number;
}

export interface FrontendTestConfigOptions {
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
   * which under vitest 4 double-instruments already-tested files and reports
   * them at a wrong (too-low) percentage. The unit config narrows this to the
   * unit-tested production tree (`src/utils/**`).
   */
  coverageInclude?: string[];
}

export function createFrontendTestConfig(options: FrontendTestConfigOptions): ViteUserConfig {
  return {
    resolve: { alias: PROJECT_ALIASES },
    // `svelte()` compiles `.svelte` island imports pulled into a test; the
    // `@astrojs/svelte` integration is Astro-only and NOT a Vitest-usable Vite
    // plugin. `svelteTesting()` (from `@testing-library/svelte`) adds the jsdom
    // `browser` resolve condition Svelte 5 needs to mount client-side and wires
    // per-test auto-cleanup. It registers both unconditionally (a global
    // `browser` resolve condition + an `afterEach` cleanup), so it has no
    // *observable* effect for suites without `.svelte` files.
    plugins: [svelte(), svelteTesting()],
    test: {
      environment: 'jsdom',
      include: options.include,
      setupFiles: options.setupFiles,
      coverage: {
        provider: 'istanbul',
        reporter: ['text', 'json', 'html'],
        reportsDirectory: options.reportsDirectory,
        include: options.coverageInclude ?? ['src/**/*'],
        exclude: [
          'src/**/*.test.ts',
          'src/**/*.test.tsx',
          'src/**/*.spec.ts',
          'src/**/*.spec.tsx',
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
