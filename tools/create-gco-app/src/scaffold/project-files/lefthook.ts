import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';

/**
 * Build the pre-commit hook commands for a frontend component.
 */
function buildFrontendHooks(component: Component): Record<string, unknown> {
  const p = component.path;
  const n = component.name;

  return {
    [`${n}-format`]: {
      root: p,
      glob: `${p}/src/*.{js,ts,jsx,tsx,astro,css,html,mdx,json,yaml,yml}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/src/*.{js,ts,jsx,tsx,astro}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-lint-css`]: {
      root: p,
      glob: `${p}/src/*.{css,astro,html,mdx}`,
      run: 'pnpm stylelint {staged_files} --cache --max-warnings 0',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/src/*.{js,ts,jsx,tsx,astro}`,
      run: 'pnpm test:unit',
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
      glob: `${p}/src/*.{ts}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/src/*.{ts}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/src/*.{ts}`,
      run: 'pnpm test:unit',
    },
    [`${n}-lint-tsc`]: {
      root: p,
      glob: `${p}/src/*.{ts}`,
      run: 'pnpm lint:tsc',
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

export interface UpdateLefthookOptions {
  /** Did any worker OR go component exist in the project BEFORE this add call? */
  hadWorkerOrGoBefore: boolean;
  /** hasComponentType flags AFTER this add call (includes the component being added). */
  hasComponentType: {
    frontend: boolean;
    worker: boolean;
    go: boolean;
  };
}

/**
 * Add hooks for a newly-added component to `lefthook.yml`.
 *
 * Two classes of hooks are appended:
 *
 * 1. Per-component pre-commit hooks (frontend / worker only) via `buildFrontendHooks`
 *    or `buildWorkerHooks`. Backend / d1 / go components have no per-component hooks.
 *
 * 2. Project-wide hooks that fire on the call that *introduces* the qualifying state:
 *      - `openapi-codegen-check` (pre-commit) — when this is the first worker or go
 *      - `<name>-performance-budgets` (pre-push) — for every frontend component
 *
 * Introduce-on-add contract: each hook is added exactly once on the introducing call.
 * Dedup-by-name in `appendHooks` then preserves user edits/deletions on later calls —
 * never reconcile-to-spec, or user customizations are clobbered.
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

  // Per-component pre-commit hooks (frontend / worker only)
  if (component.type === 'frontend') {
    appendHooks(preCommitCommands, buildFrontendHooks(component));
  } else if (component.type === 'worker') {
    appendHooks(preCommitCommands, buildWorkerHooks(component));
  }

  // Project-wide pre-commit hook: openapi-codegen-check (introduce-on-add)
  const introducingFirstWorkerOrGo =
    !options.hadWorkerOrGoBefore &&
    (options.hasComponentType.worker || options.hasComponentType.go);

  if (introducingFirstWorkerOrGo) {
    appendHooks(preCommitCommands, {
      'openapi-codegen-check': {
        glob: 'packages/openapi/{config,server,edge,common}.yaml',
        run: 'pnpm openapi:codegen:check',
      },
    });
  }

  // Per-frontend pre-push hook: performance-budgets
  if (component.type === 'frontend') {
    const prePushCommands = ensureCommandsMap(doc, 'pre-push');
    appendHooks(prePushCommands, {
      [`${component.name}-performance-budgets`]: {
        root: component.path,
        glob: `${component.path}/src/*`,
        run: 'pnpm run build && pnpm performance:build:budgets',
      },
    });
  }

  await writeFile(lefthookPath, doc.toString(), 'utf-8');
}
