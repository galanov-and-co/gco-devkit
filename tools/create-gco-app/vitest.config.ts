import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defaultExclude, defineConfig, type Plugin } from 'vitest/config';
import { COMPONENT_LAYERS, layerChain } from './src/scaffold/layers.js';

import {
  NEEDS_THE_GENERATED_PROJECT,
  TEMPLATE_UNIT_TEST_INCLUDE,
} from './scripts/template-unit-tests.js';

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * The file the `scaffolder` project leaves out in a CI shard that does not run it: `src/cli.e2e.test.ts` runs in a
 * shard of its own, and devkit-ci.yml's "Run tests" step sets `GCO_VITEST_EXCLUDE` to it in every other shard holding
 * this package (`node ci-test-shards.mjs vitest-exclude <shard>`, whose header has the whole scheme). It is read here,
 * not passed as the CLI `--exclude`: vitest merges a CLI `--exclude` only into the root config's `exclude`, and each
 * inline project below globs with its own, so the CLI flag would leave the file in. Unset (local runs, the acceptance
 * inventory, collection), nothing is left out.
 */
const CI_SHARD_EXCLUDE = process.env['GCO_VITEST_EXCLUDE'] ? [process.env['GCO_VITEST_EXCLUDE']] : [];

/**
 * The directory whose `go` the scaffolder project finds first on PATH, so its scaffolds, in process or through the
 * CLI, never download a Go module graph (gco-devkit#919). That `go` stands in for `go mod tidy` alone and runs the
 * real go for every other command; its header says why. `go-stand-in.test.ts` proves both.
 */
const GO_STAND_IN_DIR = path.join(PACKAGE_ROOT, 'test-support', 'go-stand-in');

/** Applies to both projects: the scaffolder, and the templates it ships. */
const SHARED = {
  environment: 'node',
  // Integration tests write whole scaffolds and the e2e tests start the CLI
  // under tsx, which on a loaded runner take several times their quiet time
  // (a full create with no real tidy, gco-devkit#919: 1.8 s quiet on a laptop,
  // 12.0 s for its test beside 30 busy loops on 10 cores, 20.1 s beside 60).
  // Vitest's 5s default is too tight for that; 60s is a safe ceiling that
  // still surfaces a genuine hang. Per-test timeouts (e.g. the create/install
  // e2e tests) override this where they need more.
  testTimeout: 60_000,
  // `testTimeout` does not cover hooks. The e2e suite's `afterEach` removes a
  // tmpdir holding a fully installed `node_modules`, which routinely exceeds
  // Vitest's 10s hook default on a loaded machine — surfacing as a flaky
  // "Hook timed out in 10000ms" with no assertion failure anywhere.
  hookTimeout: 60_000,
} as const;

/** Whether a module import path names a file, as TypeScript's `.js` to `.ts` mapping and index files read it. */
function hasModule(target: string): boolean {
  const stem = target.replace(/\.js$/, '');
  return [target, `${stem}.ts`, `${stem}.tsx`, path.posix.join(stem, 'index.ts')].some((file) => existsSync(file));
}

/**
 * `@/x` resolves to the OWNING template component's `src/x`.
 *
 * Every component template's tsconfig declares `"@/*": ["./src/*"]` relative to
 * itself, so the token means a different directory under `components/website`
 * than under `components/worker`. One `resolve.alias` would silently resolve a
 * worker test's `@/env` into the website template and pass against the wrong
 * file — worse than failing to resolve at all.
 *
 * A layered component (`COMPONENT_LAYERS`, `src/scaffold/layers.ts`) composes
 * `src/` from its layers, so `@/x` is tried in the `src/` of the importer's own
 * layer and each one under it, last layer first, as the scaffold's last writer
 * wins.
 */
function templateSrcAlias(): Plugin {
  const OWNER = /^(.*\/templates\/components\/([^/]+))\//;
  return {
    name: 'gco:template-src-alias',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === undefined || !source.startsWith('@/')) return null;
      const match = OWNER.exec(importer.split(path.sep).join('/'));
      if (match === null) return null;
      const [, owner, type] = match as unknown as [string, string, keyof typeof COMPONENT_LAYERS];
      const layers = COMPONENT_LAYERS[type] ?? [{ dir: '' }];
      // The importer's own layer and the ones under it that a component taking it composes (`layerChain`): a test in a
      // role overlay runs against a component without the later parts, which may replace one of its modules, and
      // without the other role's overlay.
      // The longest layer `dir` the importer sits under: `i18n/http/…` is the `i18n/http` layer, not `i18n`.
      const rel = importer.split(path.sep).join('/').slice(owner.length + 1);
      const own = layers.reduce(
        (best, { dir }, i) =>
          dir !== '' && rel.startsWith(`${dir}/`) && dir.length > (layers[best]?.dir.length ?? -1) ? i : best,
        -1,
      );
      const targets = (own === -1 ? layers : layerChain(layers, own)).map(({ dir }) =>
        path.posix.join(owner, dir, 'src', source.slice(2)),
      );
      // Unresolved in every layer: resolve against the first, so the error names a real candidate.
      const target = [...targets].reverse().find(hasModule) ?? targets[0]!;
      return this.resolve(target, importer, { skipSelf: true });
    },
  };
}

export default defineConfig({
  test: {
    globalSetup: ['../../test-temp-folder.mjs'],
    reporters: [
      'default',
      new NoUnexpectedSkips({
        allow: [
          // A copy method the host's filesystem cannot run (the `clonefile` method needs a
          // clone-capable volume, the `reflink` method a reflink-capable one): every method is
          // registered, so every host lists the same tests, and the missing one
          // skips here. The `copy` method (a plain copy) runs on every host, so a skip
          // under it stays a failure.
          ...(['clonefile', 'reflink'] as const).map((method) => ({
            file: '**/acceptance/harness/workspace.unit.test.ts',
            fullName: `copyScaffold — invariants under method ${String(method)} > *`,
          })),
        ],
      }),
    ],
    projects: [
      {
        test: {
          ...SHARED,
          name: 'scaffolder',
          root: PACKAGE_ROOT,
          env: { PATH: [GO_STAND_IN_DIR, ...(process.env['PATH'] ? [process.env['PATH']] : [])].join(path.delimiter) },
          // `acceptance/**/*.unit.test.ts` is the harness's OWN fast coverage —
          // the scaffold-and-execute rows are `*.acceptance.test.ts` and belong
          // to `vitest.acceptance.config.ts`, which globs only those. A harness
          // invariant whose only guard is a 20-minute run-tier row is effectively
          // unguarded.
          include: [
            'src/**/*.test.ts',
            'scripts/**/*.test.ts',
            'acceptance/**/*.unit.test.ts',
          ],
          // A fixture's own unit test runs inside the generated project it is copied into, never here.
          exclude: [...defaultExclude, 'acceptance/fixtures/**', ...CI_SHARD_EXCLUDE],
        },
      },
      {
        // `templates/` ships real project source with real unit tests, and none
        // of them was in any devkit gate. Which ones run here — and why the rest
        // cannot — is declared in `scripts/template-unit-tests.ts` and gated by
        // `template-unit-tests.unit.test.ts`.
        plugins: [templateSrcAlias()],
        esbuild: {
          // Vite parses the NEAREST tsconfig for every `.ts` it transforms and
          // rethrows when an `extends` will not resolve. The website template's
          // tsconfig extends `astro/tsconfigs/strict`, a preset only a GENERATED
          // project installs, so every website template file failed to
          // transform here before a single test ran. `loader: 'default'` makes
          // esbuild infer the loader from the filename, which is what skips that
          // lookup; the compiler options that change esbuild's output for these
          // files are restated below, each with its provenance. Devkit does not
          // install astro — 53 packages, a maturity gate and a licence scan —
          // for one JSON file.
          // If a future Vite loads the tsconfig unconditionally this goes RED
          // with the parse error rather than quietly wrong.
          loader: 'default',
          tsconfigRaw: {
            compilerOptions: {
              // `target` and `verbatimModuleSyntax` come from
              // `@galanov-and-co/config-typescript/base.json`, which every
              // template tsconfig extends. `useDefineForClassFields` is set by
              // no template tsconfig — it is TypeScript's default under
              // `target: es2022`, restated so the two agree explicitly.
              //
              // `verbatimModuleSyntax` is not cosmetic: with it false esbuild
              // ELIDES an import used only in type position, with it true the
              // import is KEPT. Omitting it here would transform such a module
              // one way in devkit and another in the generated project, leaving
              // whatever sits behind that import invisible until the run tier.
              target: 'es2022',
              useDefineForClassFields: true,
              verbatimModuleSyntax: true,
              // From the website template's own tsconfig. No template test is
              // `.tsx` today, but the include glob collects `.tsx` in every
              // runnable tree, and without these esbuild falls back to classic
              // JSX (`React.createElement`) for the first one added.
              jsx: 'react-jsx',
              jsxImportSource: 'react',
            },
          },
        },
        test: {
          ...SHARED,
          name: 'templates',
          root: PACKAGE_ROOT,
          include: TEMPLATE_UNIT_TEST_INCLUDE,
          exclude: [...defaultExclude, ...Object.keys(NEEDS_THE_GENERATED_PROJECT)],
        },
      },
    ],
  },
});
