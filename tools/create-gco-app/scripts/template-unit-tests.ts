/**
 * Which template unit tests devkit's own vitest runs — and why the rest cannot.
 *
 * `templates/` holds real project source, and some of it ships real unit tests.
 * None of them was in any devkit gate: `vitest.config.ts` globbed `src/`,
 * `scripts/` and `acceptance/**` only, so the six tests then in the templates were
 * absent from the scaffolder's test count and `quality:local` could not fail on
 * them. Their only automated home was the run tier's `test:unit` row — a ~16-minute gate.
 *
 * ── The rule ─────────────────────────────────────────────────────────────────
 * A template test runs here when everything it imports, transitively, resolves
 * inside DEVKIT's dependency graph, AND its subject does not depend on the
 * ENVIRONMENT the generated project would run it in. Everything else is a test
 * of the GENERATED PROJECT and can only be truthful where that project exists,
 * which is the run tier. Devkit deliberately does not install the website template's
 * runtime (astro, jsdom, svelte, playwright) to make more of them collectable:
 * a second copy of those pins is a drift surface, and a test running against
 * devkit's version of a dependency stops describing the project's.
 *
 * The environment half is the easier one to forget, because nothing goes red
 * when it is wrong. The `templates` vitest project runs EVERYTHING it collects
 * under `environment: 'node'`, with no setup files and no coverage thresholds.
 * The generated project runs the same files under jsdom (website unit tests)
 * or `@cloudflare/vitest-plugin` (worker tests), each with its own setup
 * and thresholds. A test whose subject reaches for a DOM global, a Workers
 * runtime API, or anything a setup file installs can pass here and behave
 * differently there — green in seconds, with only the run tier able to see the difference.
 * Collectable is not equivalent: what runs here is a fast subset of the
 * project's own run, never a substitute for it.
 *
 * ── What happens if you guess wrong ──────────────────────────────────────────
 * A new template test is collected by DEFAULT — the includes are whole-tree
 * globs, not a file list. If it cannot run here, the run goes red at collection
 * with the unresolved import named, and the fix is to add it to
 * `NEEDS_THE_GENERATED_PROJECT` with the reason. `template-unit-tests.unit.test.ts`
 * closes the other direction: every template unit test must land in exactly one
 * bucket, so a file in none of them fails rather than quietly going unrun.
 */

/**
 * Template trees whose unit tests run under devkit's vitest.
 *
 * `templates/components/mobile` is deliberately absent, and for a reason that
 * is not about dependencies: its tests are **Jest** (jest-expo preset, React
 * Native, `@testing-library/react-native`) and can only run inside a scaffolded
 * app. A blanket `templates/**` glob would collect them into vitest and break.
 */
export const DEVKIT_RUNNABLE_TEMPLATE_TREES = [
  'templates/components/website',
  'templates/components/worker',
  'templates/root',
] as const;

/**
 * DEVKIT-owned tests that must run in the `templates` project rather than the
 * `scaffolder` one, because they IMPORT a template module.
 *
 * The website template's tsconfig extends `astro/tsconfigs/strict`, which only
 * a generated project installs, and Vite rethrows when an `extends` will not
 * resolve — so the `scaffolder` project cannot transform a template file at all.
 * The `templates` project is where those compiler options are restated inline.
 *
 * `parity/` is a directory of its own precisely so this stays a one-way street:
 * the `scaffolder` project collects `src/`, `scripts/` and `acceptance/`, so a
 * test placed in any of those would be collected by BOTH projects and the
 * scaffolder run would fail at import.
 */
export const DEVKIT_TESTS_NEEDING_THE_TEMPLATE_TRANSFORM = [
  'parity/**/*.unit.test.{ts,tsx}',
] as const;

/** The vitest `include` for the `templates` project. */
export const TEMPLATE_UNIT_TEST_INCLUDE = [
  ...DEVKIT_RUNNABLE_TEMPLATE_TREES.map((tree) => `${tree}/**/*.unit.test.{ts,tsx}`),
  ...DEVKIT_TESTS_NEEDING_THE_TEMPLATE_TRANSFORM,
];

/** The Jest bucket: a different RUNNER, not a different dependency set. */
export const JEST_TEMPLATE_TREES = ['templates/components/mobile'] as const;

/**
 * Template unit tests that need the generated project's dependency graph, with
 * the dependency that puts them there. Each is also the vitest `exclude` entry,
 * so the reason and the exclusion cannot drift apart.
 *
 * These are NOT unrun — the run tier runs them inside a real scaffold, where the packages
 * below are installed at the catalog's versions.
 */
export const NEEDS_THE_GENERATED_PROJECT: Readonly<Record<string, string>> = {
  'templates/components/website/scripts/seo/seo-validation.unit.test.ts':
    'its subject `seo-validation.ts` imports `jsdom`',
  'templates/components/website/scripts/frontend-mode.unit.test.ts':
    'it imports `switch-frontend-mode.ts` — the only other writer of the file it ' +
    'parses — and that module imports `execa`, a generated-project dependency',
  'templates/components/website/scripts/wrangler-worker-names.unit.test.ts':
    'imports `wrangler`, a generated-project dependency, and reads Worker names with it',
  'templates/components/website/scripts/performance/assert-page-weight-budgets.unit.test.ts':
    'imports `jsdom`, and its subject imports `es-module-lexer`',
  'templates/components/website/src/i18n/format.unit.test.ts':
    'imports `@galanov-and-co/i18n`, which is a generated website runtime dependency and is intentionally not installed in devkit',
  'templates/components/website/scripts/a11y/config-manager.unit.test.ts':
    'its subject `config-manager.ts` imports `zod`, a generated website runtime dependency',
  'templates/components/worker/http/tests/middleware/error-handler.unit.test.ts':
    'imports `tests/helpers/test-env.ts`, which imports `cloudflare:test` and `cloudflare:workers` (the ' +
    '@cloudflare/vitest-plugin runtime), and `hono`, a generated Worker runtime dependency',
  'templates/components/worker/http/tests/greeting/routes.unit.test.ts':
    'imports `tests/helpers/test-env.ts`, which imports `cloudflare:test` and `cloudflare:workers` (the ' +
    '@cloudflare/vitest-plugin runtime), and `hono`, a generated Worker runtime dependency',
  'templates/components/worker/http/tests/middleware/d1-session.unit.test.ts':
    'imports `hono`, a generated Worker runtime dependency, and `src/worker.generated.ts`, which the scaffolder ' +
    'renders from its `.eta`',
  'templates/components/worker/durable-object/tests/migrations.unit.test.ts':
    'imports `src/worker.generated.ts`, which the scaffolder renders from its `.eta`, and reads the host\'s ' +
    '`drizzle/<Class>/` through root-relative `import.meta.glob`',
  'templates/components/worker/i18n/http/tests/i18n/env.unit.test.ts':
    'imports `cloudflare:workers` (the @cloudflare/vitest-plugin runtime) and reads the catalog through ASSETS, ' +
    "which `gco-i18n sync` fills in the generated project",
  'templates/components/worker/i18n/http/tests/i18n/error-messages.unit.test.ts':
    'imports `cloudflare:workers` (the @cloudflare/vitest-plugin runtime) and reads the catalog through ASSETS, ' +
    "which `gco-i18n sync` fills in the generated project",
  'templates/components/worker/i18n/http/tests/i18n/negotiate.unit.test.ts':
    'imports `src/i18n/locales.ts`, which `gco-i18n sync` writes in the generated project, and ' +
    '`@galanov-and-co/i18n`, a generated Worker runtime dependency',
  'templates/components/worker/i18n/durable-object/tests/i18n/render.unit.test.ts':
    'imports `cloudflare:workers` (the @cloudflare/vitest-plugin runtime) and `src/i18n/locales.ts`, which ' +
    '`gco-i18n sync` writes in the generated project, and reads the catalog through ASSETS',
  'templates/components/worker/i18n/http/tests/i18n/request.unit.test.ts':
    'imports `cloudflare:workers` (the @cloudflare/vitest-plugin runtime) and `src/i18n/locales.ts`, which ' +
    '`gco-i18n sync` writes in the generated project',
  'templates/components/website/scripts/a11y/check-accessibility.unit.test.ts':
    'keeps the real `ConfigLoadError` from `config-manager.ts`, which imports `zod`, a generated website runtime dependency',
  'templates/components/website/src/locale-router.unit.test.ts':
    'imports `src/i18n/component-root.ts`, which the scaffolder renders from its `.eta`, and ' +
    '`src/i18n/locales.ts`, which `gco-i18n sync` writes in the generated project',
  'templates/components/website/src/middleware.unit.test.ts':
    'its subject `src/middleware.ts` imports the `astro:middleware` virtual module, which only Astro resolves',
  'templates/components/website/scripts/i18n/assert-build.unit.test.ts':
    'its subject imports `src/i18n/locales.ts`, which `gco-i18n sync` writes in the generated project',
  'templates/components/website/src/i18n/fonts.unit.test.ts':
    'imports `src/i18n/locales.ts`, which `gco-i18n sync` writes in the generated project',
  'templates/components/website/src/i18n/self-hosted-fonts.unit.test.ts':
    'its subject imports `@fontsource/*` CSS through Vite `?url`, and the packages are generated website ' +
    'dependencies',
  'templates/components/website/src/i18n/seo-thresholds.unit.test.ts':
    "reads the product's `i18n/en.json`, which exists only at a generated project's root",
  'templates/components/website/src/i18n/offer.unit.test.ts':
    'imports `src/i18n/locales.ts` and `src/i18n/picker-table.ts`, which `gco-i18n sync` writes in the generated ' +
    'project, and `@galanov-and-co/i18n`, a generated website runtime dependency',
  'templates/components/website/src/i18n/served-locale.unit.test.ts':
    'its subject imports `src/i18n/locales.ts`, which `gco-i18n sync` writes in the generated project',
  'templates/components/website/scripts/served-pages.unit.test.ts':
    'imports `src/i18n/component-root.ts`, which the scaffolder renders from its `.eta`',
};
