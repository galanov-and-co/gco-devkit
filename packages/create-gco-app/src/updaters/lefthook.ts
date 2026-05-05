import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../engine/template.js';

/**
 * Build the pre-commit hook commands for a frontend component.
 */
function buildFrontendHooks(component: Component): Record<string, unknown> {
  const p = component.path;
  const n = component.name;

  return {
    [`${n}-format`]: {
      root: p,
      glob: `${p}/src/**/*.{js,ts,jsx,tsx,astro,css,html,mdx,json,yaml,yml}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/src/**/*.{js,ts,jsx,tsx,astro}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-lint-css`]: {
      root: p,
      glob: `${p}/src/**/*.{css,astro,html,mdx}`,
      run: 'pnpm stylelint {staged_files} --cache --max-warnings 0',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/src/**/*.{js,ts,jsx,tsx,astro}`,
      run: 'pnpm test:unit',
    },
    [`${n}-lint-tsc`]: {
      root: p,
      glob: `${p}/src/**/*.{ts,tsx}`,
      run: 'pnpm lint:tsc',
    },
    [`${n}-lint-astro`]: {
      root: p,
      glob: `${p}/src/**/*.astro`,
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
      glob: `${p}/src/**/*.{ts}`,
      stage_fixed: true,
      run: 'pnpm prettier --write {staged_files}',
    },
    [`${n}-lint-code`]: {
      root: p,
      glob: `${p}/src/**/*.{ts}`,
      stage_fixed: true,
      run: 'pnpm eslint --fix --no-warn-ignored {staged_files}',
    },
    [`${n}-test-unit`]: {
      root: p,
      glob: `${p}/src/**/*.{ts}`,
      run: 'pnpm test:unit',
    },
    [`${n}-lint-tsc`]: {
      root: p,
      glob: `${p}/src/**/*.{ts}`,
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
 * Add hooks for a frontend or worker component to `lefthook.yml`.
 * Backend and d1 components are skipped — they don't have lefthook hooks.
 */
export async function updateLefthook(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type !== 'frontend' && component.type !== 'worker') return;

  const lefthookPath = path.join(projectRoot, 'lefthook.yml');

  let doc: yaml.Document;

  if (existsSync(lefthookPath)) {
    const content = await readFile(lefthookPath, 'utf-8');
    doc = yaml.parseDocument(content);
  } else {
    doc = yaml.parseDocument('pre-commit:\n  parallel: true\n  commands: {}\n');
  }

  // Ensure pre-commit section exists
  let preCommit = doc.get('pre-commit');
  if (!preCommit || !(preCommit instanceof yaml.YAMLMap)) {
    doc.set('pre-commit', yaml.parseDocument('parallel: true\ncommands: {}\n').contents);
    preCommit = doc.get('pre-commit');
  }

  // Ensure commands section exists
  let commands = (preCommit as yaml.YAMLMap).get('commands');
  if (!commands || !(commands instanceof yaml.YAMLMap)) {
    (preCommit as yaml.YAMLMap).set('commands', new yaml.YAMLMap());
    commands = (preCommit as yaml.YAMLMap).get('commands');
  }

  const commandsMap = commands as yaml.YAMLMap;

  const hooks =
    component.type === 'frontend'
      ? buildFrontendHooks(component)
      : buildWorkerHooks(component);

  for (const [key, value] of Object.entries(hooks)) {
    // Check if hook already exists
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

  await writeFile(lefthookPath, doc.toString(), 'utf-8');
}
