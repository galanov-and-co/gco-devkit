import {
  createTsConfig,
  createTestConfig,
  prettierConfig,
} from "@galanov-and-co/config-eslint";
import local from "@galanov-and-co/eslint-rules";
import { defineConfig } from "eslint/config";
import globals from "globals";
import { acceptanceLintPlugin } from "./acceptance/harness/skip-lint.ts";

/** Use explicit tsconfig.eslint.json so scripts and config files are included. */
function withEslintTsConfig(base) {
  return {
    ...base,
    languageOptions: {
      ...base.languageOptions,
      parserOptions: {
        projectService: false,
        project: "./tsconfig.eslint.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
  };
}

/** Base TS config for the source block, captured so its plugins survive. */
const sourceBase = withEslintTsConfig(createTsConfig(globals.node, import.meta.dirname));

export default defineConfig([
  {
    // The live-count, hy-e2e and probe-island fixtures' module, pages and routes are scaffold source, like
    // `templates/`: they resolve the scaffold's aliases and dependencies and are built there.
    ignores: [
      "node_modules",
      "dist",
      "coverage",
      ".scaffolded-dev-app",
      // Templates are linted by `pnpm lint:templates` with the generated project's own config (gco-devkit#1323).
      "templates/**",
      "acceptance/fixtures/live-count-island/module/**",
      "acceptance/fixtures/live-count-island/pages/**",
      "acceptance/fixtures/hy-e2e/website/**",
      "acceptance/fixtures/hy-e2e/worker/**",
      "acceptance/fixtures/ssr-format/website/**",
      "acceptance/fixtures/probe-island/**",
    ],
  },

  // ============================================================================
  // Source Files (CLI — run via Node.js)
  // ============================================================================
  {
    ...sourceBase,
    files: ["**/*.ts"],
    ignores: ["src/__tests__/**"],
    // Merge (not replace) the base plugins so `promise`/`import-x` stay registered
    // alongside `local` — otherwise a future `import-x/*`/`promise/*` rule here errors.
    plugins: { ...sourceBase.plugins, local },
    rules: {
      // Defensive and inert today: this `rules` object REPLACES the shared
      // config's rules (it does not spread `sourceBase.rules`), so no ordering
      // rule reaches these sources with or without the key below. It keeps
      // ordering off if the block ever merges the shared rules.
      "import-x/order": "off",
      // Importing a *.test.* module executes it, re-registering its suites into
      // the importer and silently inflating the suite (the d689005 bug). Forbid
      // it. Both globs are required: the bare specifier and the .test.js ESM form.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/*.test", "**/*.test.*"],
              message:
                "Do not import a *.test.* module — importing it executes it and re-registers its suites into the importer (inflates the suite; see d689005). Move shared values into a plain non-test module (e.g. engine/template-fixture.ts) and import that.",
            },
          ],
        },
      ],
      // A `g`/`y`-flagged RegExp reused as a `.test()` predicate carries
      // `lastIndex` across calls and silently skips subjects (the 5d0f012 bug).
      "local/no-global-regex-test-predicate": "error",
    },
  },

  // ============================================================================
  // Acceptance files: the skip lint (acceptance/harness/skip-lint.ts)
  // ============================================================================
  {
    // `*.acceptance.shared.ts`: a protocol several acceptance files register (`run-lefthook-*`).
    files: [
      "acceptance/**/*.acceptance.test.ts",
      "acceptance/**/*.acceptance.shared.ts",
      "acceptance/**/*.contract.test.ts",
    ],
    plugins: { acceptance: acceptanceLintPlugin },
    // An `eslint-disable` comment would turn the skip lint off one line at a time; none is in use.
    linterOptions: { noInlineConfig: true },
    rules: { "acceptance/no-skips": "error" },
  },

  // ============================================================================
  // Test Files
  // ============================================================================
  {
    ...withEslintTsConfig(
      createTestConfig(local, globals.node, import.meta.dirname)
    ),
    files: ["src/__tests__/**/*.ts"],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
