import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';

/**
 * The `-test-unit` pre-commit command for every TS component (gco-devkit#240).
 *
 * It runs only the unit tests that import a staged file, so commit time scales
 * with the change rather than with the suite. Measured in nightale: 46 s per commit
 * for the whole suite, 1.5 s for the related run.
 *
 * Each component's `test:unit:related` script keeps the `i18n:sync` prefix,
 * because the tests import the generated catalogs. It drops `--coverage`, because
 * a partial run cannot meet a whole-suite threshold.
 *
 * It also names the component's architecture test, which reads the source tree
 * from disk and imports none of it, so no staged file is ever related to it. It is
 * the component's only check for cycles between domain modules (the ESLint boundary
 * rule detects none), so it keeps running on every commit. Because of it the run never collects zero tests, so the script needs no
 * `--passWithNoTests`.
 *
 * Every other unit test runs only when a staged file is related to it, and in full
 * through `test:unit` in CI and `quality:local`.
 */
const UNIT_RELATED_RUN = 'pnpm test:unit:related {staged_files}';

/**
 * Build the pre-commit hook commands for a website component.
 */
function buildWebsiteHooks(component: Component): Record<string, unknown> {
  const p = component.path;
  const n = component.name;

  return {
    [`${n}-format`]: {
      root: p,
      glob: `${p}/src/*.{js,ts,jsx,tsx,astro,svelte,css,html,mdx,json,yaml,yml}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/src/*.{js,ts,jsx,tsx,astro,svelte}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-lint-css`]: {
      root: p,
      glob: `${p}/src/*.{css,astro,svelte,html,mdx}`,
      run: 'pnpm stylelint {staged_files} --cache --max-warnings 0',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/src/*.{js,ts,jsx,tsx,astro,svelte}`,
      run: UNIT_RELATED_RUN,
    },
    [`${n}-lint-tsc`]: {
      root: p,
      glob: `${p}/src/*.{ts,tsx}`,
      run: 'pnpm lint:tsc',
    },
    [`${n}-lint-astro`]: {
      root: p,
      glob: `${p}/src/*.astro`,
      run: 'pnpm lint:astro',
    },
    [`${n}-lint-svelte`]: {
      root: p,
      glob: `${p}/src/*.svelte`,
      run: 'pnpm lint:svelte',
    },
  };
}

/** The pre-commit hook commands for the shared UI library. */
function buildUiLibraryHooks(): Record<string, unknown> {
  const p = 'packages/ui-library';

  return {
    'ui-library-format': {
      root: p,
      glob: `${p}/*.{js,ts,astro,svelte,css,json}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    'ui-library-lint-code': {
      root: p,
      glob: `${p}/*.{js,ts,astro,svelte}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    'ui-library-lint-css': {
      root: p,
      glob: `${p}/src/*.{css,astro,svelte}`,
      run: 'pnpm stylelint {staged_files} --max-warnings 0',
    },
    'ui-library-lint-types': {
      root: p,
      glob: `${p}/*.{ts,astro,svelte,css}`,
      run: 'pnpm lint:types',
    },
  };
}

/**
 * Build the pre-commit hook commands for a worker component.
 */
function buildWorkerHooks(component: Component): Record<string, unknown> {
  const p = component.path;
  const n = component.name;

  return {
    [`${n}-format`]: {
      root: p,
      glob: `${p}/src/*.ts`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/src/*.ts`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/src/*.ts`,
      run: UNIT_RELATED_RUN,
    },
    [`${n}-lint-tsc`]: {
      root: p,
      glob: `${p}/src/*.ts`,
      run: 'pnpm lint:tsc',
    },
  };
}

/**
 * Build the pre-commit hook commands for a mobile (Expo/React Native)
 * component. Mirrors the worker shape — a TS package with the same fast
 * checks — with two platform divergences: the glob is rooted at the component
 * dir rather than at `<component>/src` (RN source is JSX and nests under
 * `app/`, `modules/`, `theme/`, …, and there are first-class sources at the
 * component root: `app.config.ts`, `env.d.ts`, `expo-env.d.ts`), and there is
 * NO pre-push hook (native builds / Maestro E2E are far too heavy for hooks and
 * can't even run locally in seconds).
 *
 * ONE `*`, NEVER `**` (gco-devkit#485). The scaffolded `lefthook.yml` sets
 * `glob_matcher: gobwas`, and lefthook compiles patterns with
 * `glob.Compile(pattern)` — no separator argument — so `*` matches any run of
 * characters INCLUDING `/`, i.e. any depth including zero. `**` is the same
 * "match anything" too, but the literal slash that follows it in a
 * `<dir>` + doublestar + `/<pattern>` glob then requires at least one real
 * directory. Measured under lefthook 2.1.10, the old mobile glob
 * handed the hook only the nested files and silently
 * dropped `mobile/app/app.config.ts` — every facet-root source file skipped
 * prettier, eslint, tsc and the unit tests at pre-commit. The single-`*` form is
 * a strict superset, and it is what every website/worker hook below already
 * uses and what `lefthook.yml.eta`'s own header prescribes.
 */
function buildMobileHooks(component: Component): Record<string, unknown> {
  const p = component.path;
  const n = component.name;

  return {
    [`${n}-format`]: {
      root: p,
      glob: `${p}/*.{ts,tsx}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/*.{ts,tsx}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-lint-tsc`]: {
      root: p,
      glob: `${p}/*.{ts,tsx}`,
      run: 'pnpm lint:tsc',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/*.{ts,tsx}`,
      run: UNIT_RELATED_RUN,
    },
  };
}

/**
 * Build the pre-push hook command for a Go component.
 *
 * Go has no per-component pre-commit hooks — `make quality`
 * (fmt-check / lint / openapi-codegen-check / test-cover / build) is heavy, so
 * it runs at pre-push, gated by a glob so it fires only when this specific Go
 * component's `*.go` files are in the push. One `*`, never a doublestar, for
 * the reason spelled out on `buildMobileHooks`: the old `server/api` glob
 * skipped a package-root `main.go` outright (gco-devkit#485). `root:` scopes `make` to the
 * component directory, mirroring how the website/worker hooks scope `run`.
 */
function buildGoPrePushHooks(component: Component): Record<string, unknown> {
  const p = component.path;
  const n = component.name;

  return {
    [`${n}-quality`]: {
      root: p,
      glob: `${p}/*.go`,
      run: 'make quality',
    },
  };
}

/** Convert a plain JS object to a yaml node via stringify + parse roundtrip */
function toNode(value: unknown): yaml.Node {
  const doc = yaml.parseDocument(yaml.stringify(value));
  return doc.contents as yaml.Node;
}

/**
 * Ensure `<section>.commands` exists as a YAMLMap on the doc and return it.
 * Mirrors the defensive pattern used for pre-commit so pre-push works the same way.
 */
function ensureCommandsMap(
  doc: yaml.Document,
  section: string,
): yaml.YAMLMap {
  let sectionNode = doc.get(section);
  if (!sectionNode || !(sectionNode instanceof yaml.YAMLMap)) {
    doc.set(
      section,
      yaml.parseDocument('parallel: true\ncommands: {}\n').contents,
    );
    sectionNode = doc.get(section);
  }

  let commands = (sectionNode as yaml.YAMLMap).get('commands');
  if (!commands || !(commands instanceof yaml.YAMLMap)) {
    (sectionNode as yaml.YAMLMap).set('commands', new yaml.YAMLMap());
    commands = (sectionNode as yaml.YAMLMap).get('commands');
  }

  return commands as yaml.YAMLMap;
}

/**
 * Append entries to a commands map, skipping any name that already exists.
 * The dedup-by-name check is what gives `updateLefthook` its custom-edit-friendly
 * behavior: user-edited or user-deleted hooks are left alone on subsequent calls.
 */
function appendHooks(
  commandsMap: yaml.YAMLMap,
  hooks: Record<string, unknown>,
): void {
  for (const [key, value] of Object.entries(hooks)) {
    const alreadyExists = commandsMap.items.some(
      (pair) =>
        pair instanceof yaml.Pair &&
        (pair.key instanceof yaml.Scalar
          ? pair.key.value === key
          : String(pair.key) === key),
    );

    if (!alreadyExists) {
      commandsMap.add(new yaml.Pair(new yaml.Scalar(key), toNode(value)));
    }
  }
}

/**
 * What the `openapi-codegen-check` hook runs on: `packages/openapi/*.yaml`, and the `openapi.yaml` in each internal
 * component's directory. Under the `gobwas` matcher a `*` crosses directories.
 */
const OPENAPI_GLOB = '*openapi*.yaml';

/** The glob the hook had when a project held two specs, by name. */
const OPENAPI_GLOB_WITHOUT_AREAS = 'packages/openapi/{config,server,edge,common}.yaml';

export interface UpdateLefthookOptions {
  /** Did any worker OR go component exist in the project BEFORE this add call? */
  hadWorkerOrGoBefore: boolean;
  /** Does this add call bring `packages/ui-library`? */
  bringsLibrary: boolean;
  /** hasComponentType flags AFTER this add call (includes the component being added). */
  hasComponentType: {
    website: boolean;
    worker: boolean;
    go: boolean;
  };
}

/**
 * Add hooks for a newly-added component to `lefthook.yml`.
 *
 * `updateLefthook` is the SOLE source of truth for every CONDITIONAL hook — one
 * that exists only because of what the project contains. That is every
 * per-component hook, plus the project-wide `openapi-codegen-check`, which
 * appears only once a worker or go service does, and the `ui-library-*` hooks,
 * which come with `packages/ui-library`.
 *
 * The distinction is conditional vs UNCONDITIONAL, not per-component vs
 * project-wide. `lefthook.yml.eta` is the static skeleton and owns the
 * unconditional hooks — the ones every project has from birth whatever it
 * contains: `secret-scan` and `i18n-check` (pre-commit), `gco-doctor` (pre-push),
 * and `commitlint` and `i18n-scope` (commit-msg). Most of those are project-wide,
 * so "project-wide ⇒ this function" was never the rule.
 *
 * Both the `create` flow (which scaffolds components via `addComponent`) and the
 * standalone `add` command run this function, so create-time and add-time
 * components can no longer drift.
 *
 * Three classes of hooks are appended:
 *
 * 1. Per-component pre-commit hooks (website / worker / mobile) via
 *    `buildWebsiteHooks`, `buildWorkerHooks`, or `buildMobileHooks`. Go / d1
 *    components have no per-component pre-commit hooks.
 *
 * 2. Per-component pre-push hooks:
 *      - `<name>-page-weight` — for every website component
 *      - `<name>-quality` (`make quality`, glob-gated to that component's
 *        `*.go` files) — for every go component
 *
 * 3. Project-wide hooks that fire on the call that *introduces* the qualifying state:
 *      - `openapi-codegen-check` (pre-commit) — when this is the first worker or go
 *      - `ui-library-format`, `ui-library-lint-code`, `ui-library-lint-css` and `ui-library-lint-types` (pre-commit) —
 *        when the call brings `packages/ui-library`
 *
 * The skeleton's `prevent-commit-to-main`, `secret-scan` and `i18n-check`
 * (pre-commit), `prevent-push-to-main` and `gco-doctor` (pre-push), and
 * `commitlint` and `i18n-scope` (commit-msg) are unconditional — never introduced
 * by a component — and stay in the `.eta`.
 *
 * The two branch guards belong there specifically because they are project-wide and
 * unconditional: routed through this function instead, they would only ever be written
 * on the call that adds a component, so a project that never gains one would be born
 * with `main` unguarded.
 *
 * Introduce-on-add contract: each hook is added exactly once on the introducing call.
 * Dedup-by-name in `appendHooks` then preserves user edits/deletions on later calls —
 * never reconcile-to-spec, or user customizations are clobbered. The one value a later call changes is the
 * `openapi-codegen-check` glob, and only while it is the very one an earlier scaffold wrote.
 *
 * Callers MUST pass `options` derived from authoritative in-memory state, NOT by
 * re-reading `.gco.spec.json` from disk: `addComponent` calls this BEFORE it writes
 * the manifest (`updateLefthook` at add.ts line 149, `appendComponent` at line 156),
 * so the on-disk manifest is stale at this point.
 */
export async function updateLefthook(
  projectRoot: string,
  component: Component,
  options: UpdateLefthookOptions,
): Promise<void> {
  const lefthookPath = path.join(projectRoot, 'lefthook.yml');

  let doc: yaml.Document;

  if (existsSync(lefthookPath)) {
    const content = await readFile(lefthookPath, 'utf-8');
    doc = yaml.parseDocument(content);
  } else {
    doc = yaml.parseDocument('pre-commit:\n  parallel: true\n  commands: {}\n');
  }

  const preCommitCommands = ensureCommandsMap(doc, 'pre-commit');

  // Per-component pre-commit hooks (website / worker / mobile)
  if (component.type === 'website') {
    appendHooks(preCommitCommands, buildWebsiteHooks(component));
  } else if (component.type === 'worker') {
    appendHooks(preCommitCommands, buildWorkerHooks(component));
  } else if (component.type === 'mobile') {
    appendHooks(preCommitCommands, buildMobileHooks(component));
  }

  if (options.bringsLibrary) appendHooks(preCommitCommands, buildUiLibraryHooks());

  // Project-wide pre-commit hook: openapi-codegen-check (introduce-on-add)
  const introducingFirstWorkerOrGo =
    !options.hadWorkerOrGoBefore &&
    (options.hasComponentType.worker || options.hasComponentType.go);

  if (introducingFirstWorkerOrGo) {
    appendHooks(preCommitCommands, {
      'openapi-codegen-check': {
        glob: OPENAPI_GLOB,
        run: 'pnpm openapi:codegen:check',
      },
    });
  }
  // A project from before areas names its two specs: one that still has that very glob takes in every spec.
  const checkGlob = ['openapi-codegen-check', 'glob'];
  if (preCommitCommands.getIn(checkGlob) === OPENAPI_GLOB_WITHOUT_AREAS) preCommitCommands.setIn(checkGlob, OPENAPI_GLOB);

  // Per-website pre-push hook: page-weight budgets
  if (component.type === 'website') {
    const prePushCommands = ensureCommandsMap(doc, 'pre-push');
    appendHooks(prePushCommands, {
      [`${component.name}-page-weight`]: {
        root: component.path,
        glob: `${component.path}/src/*`,
        run: 'pnpm run build && pnpm performance:page-weight',
      },
    });
  }

  // Per-go pre-push hook: make quality (glob-gated to this component's .go files)
  if (component.type === 'go') {
    const prePushCommands = ensureCommandsMap(doc, 'pre-push');
    appendHooks(prePushCommands, buildGoPrePushHooks(component));
  }

  await writeFile(lefthookPath, doc.toString(), 'utf-8');
}
