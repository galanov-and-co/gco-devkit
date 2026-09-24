/**
 * Which template unit tests devkit's own vitest runs — and why the rest cannot.
 *
 * `templates/` holds real project source, and some of it ships real unit tests.
 * None of them was in any devkit gate: `vitest.config.ts` globbed `src/`,
 * `scripts/` and `acceptance/**` only, so the six tests Phase 2 added were
 * absent from the scaffolder's test count and `quality:local` could not fail on
 * them. Their only automated home was T3's `test:unit` row — a ~16-minute gate.
 *
 * ── The rule ─────────────────────────────────────────────────────────────────
 * A template test runs here when everything it imports, transitively, resolves
 * inside DEVKIT's dependency graph, AND its subject does not depend on the
 * ENVIRONMENT the generated project would run it in. Everything else is a test
 * of the GENERATED PROJECT and can only be truthful where that project exists,
 * which is T3. Devkit deliberately does not install the frontend template's
 * runtime (astro, jsdom, svelte, playwright) to make more of them collectable:
 * a second copy of those pins is a drift surface, and a test running against
 * devkit's version of a dependency stops describing the project's.
 *
 * The environment half is the easier one to forget, because nothing goes red
 * when it is wrong. The `templates` vitest project runs EVERYTHING it collects
 * under `environment: 'node'`, with no setup files and no coverage thresholds.
 * The generated project runs the same files under jsdom (frontend unit tests)
 * or `@cloudflare/vitest-pool-workers` (worker tests), each with its own setup
 * and thresholds. A test whose subject reaches for a DOM global, a Workers
 * runtime API, or anything a setup file installs can pass here and behave
 * differently there — green in seconds, with only T3 able to see the difference.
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
  'templates/components/frontend',
  'templates/components/worker',
  'templates/root',
] as const;

/**
 * DEVKIT-owned tests that must run in the `templates` project rather than the
 * `scaffolder` one, because they IMPORT a template module.
 *
 * The frontend template's tsconfig extends `astro/tsconfigs/strict`, which only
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
 * These are NOT unrun — T3 runs them inside a real scaffold, where the packages
 * below are installed at the catalog's versions.
 */
export const NEEDS_THE_GENERATED_PROJECT: Readonly<Record<string, string>> = {
  'templates/components/frontend/scripts/seo/seo-validation.unit.test.ts':
    'its subject `seo-validation.ts` imports `jsdom`',
  'templates/components/frontend/scripts/i18n/leak-sweep-scan.unit.test.ts':
    'its subject `leak-sweep-scan.ts` imports `jsdom`',
  'templates/components/frontend/scripts/i18n/string-coverage-scan.unit.test.ts':
    'its subject `string-coverage-scan.ts` imports `jsdom`',
  'templates/components/frontend/scripts/frontend-mode.unit.test.ts':
    'it imports `switch-frontend-mode.ts` — the only other writer of the file it ' +
    'parses — and that module imports `execa`, a generated-project dependency',
  'templates/components/frontend/scripts/wrangler-worker-names.unit.test.ts':
    'imports `wrangler`, a generated-project dependency, and reads Worker names with it',
  'templates/components/frontend/scripts/performance/assert-page-weight-budgets.unit.test.ts':
    'imports `jsdom`, and its subject imports `es-module-lexer`',
  'templates/components/frontend/src/modules/counter/components/Counter.unit.test.ts':
    'imports `@testing-library/svelte` and a `.svelte` component — needs the ' +
    'svelte plugin and a jsdom environment, not just the packages',
  'templates/components/frontend/src/modules/counter/components/CounterLabelMarkup.unit.test.ts':
    'imports `@testing-library/svelte`, a `.svelte` component, and generated ' +
    '`@/paraglide/messages.js` — needs the generated project runtime',
  'templates/components/frontend/src/modules/locale-switcher/components/LocaleSwitcher.unit.test.ts':
    'imports `@testing-library/svelte` and a `.svelte` component, and its ' +
    'subject reads `document.cookie` and `window.location` — needs the svelte ' +
    'plugin and a jsdom environment, not just the packages',
  'templates/components/frontend/src/i18n/compiled-messages.unit.test.ts':
    'imports `@/paraglide/messages.js`, which does not exist until the ' +
    "generated project's `pnpm i18n:compile` runs — the whole point of the " +
    'test is that the compiler can succeed and emit nothing',
  'templates/components/frontend/src/i18n/pseudo-negotiation.unit.test.ts':
    'imports the two deployed negotiation entry points — `src/middleware.ts` needs ' +
    'the `astro:middleware` alias and generated `@/paraglide/server.js`, and ' +
    '`src/locale-router.ts` reaches scaffolder-rendered modules ' +
    '(`src/i18n/component-root.ts`, `src/i18n/locales.ts`)',
  'templates/components/frontend/src/i18n/catalog-parity.unit.test.ts':
    'reads scaffolder-rendered locales and message catalogs from the generated project `messages/` tree',
  'templates/components/frontend/src/i18n/markup-message.react.unit.test.tsx':
    'imports `@testing-library/react` and generated @/paraglide/messages.js, so it needs the generated project runtime',
  'templates/components/frontend/src/i18n/format.unit.test.ts':
    'imports `@galanov-and-co/i18n`, which is a generated frontend runtime dependency and is intentionally not installed in devkit',
  'templates/components/frontend/scripts/a11y/config-manager.unit.test.ts':
    'its subject `config-manager.ts` imports `zod`, a generated frontend runtime dependency',
  'templates/components/frontend/scripts/a11y/check-accessibility.unit.test.ts':
    'keeps the real `ConfigLoadError` from `config-manager.ts`, which imports `zod`, a generated frontend runtime dependency',
};
