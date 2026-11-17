#!/usr/bin/env node
/**
 * Every workspace package that carries an ESLint config names its lint scripts per
 * portfolio/rules/code-style.md §2 (gco-devkit#1305):
 *
 *   "lint:code": "eslint . --max-warnings 0"   check-only, what CI runs
 *   "lint:fix":  "eslint . --fix"              local and agent auto-fixing
 *
 * and no workspace project, the root included, keeps a bare `lint` script, so `pnpm -r --if-present run lint:code`
 * reaches every linted package and a stray `lint` cannot hold a second, drifting definition. An ESLint config is
 * any file name ESLint 10 loads: eslint.config.{js,mjs,cjs,ts,mts,cts}.
 *
 * Node built-ins only, like ci-test-shards.mjs, whose workspace reading this reuses.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceDirs } from './ci-test-shards.mjs';

export const LINT_CODE = 'eslint . --max-warnings 0';
export const LINT_FIX = 'eslint . --fix';
const ESLINT_CONFIG = /^eslint\.config\.[cm]?[jt]s$/;

function bareLint(scripts) {
  return Object.hasOwn(scripts, 'lint');
}

/** Each problem with the workspace's lint scripts, and the number of packages carrying an ESLint config. */
export function lintScriptProblems(root) {
  const problems = [];
  let linted = 0;
  const rootScripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {};
  if (bareLint(rootScripts)) {
    problems.push(
      'root package.json: has a bare "lint" script; name the check-only script "lint:code"',
    );
  }
  for (const dir of workspaceDirs(root)) {
    const file = join(root, dir, 'package.json');
    if (!existsSync(file)) continue;
    const scripts = JSON.parse(readFileSync(file, 'utf8')).scripts ?? {};
    if (bareLint(scripts)) {
      problems.push(`${dir}: has a bare "lint" script; name the check-only script "lint:code"`);
    }
    if (!readdirSync(join(root, dir)).some((name) => ESLINT_CONFIG.test(name))) continue;
    linted += 1;
    if (scripts['lint:code'] !== LINT_CODE) {
      problems.push(`${dir}: "lint:code" must be "${LINT_CODE}"`);
    }
    if (scripts['lint:fix'] !== LINT_FIX) {
      problems.push(`${dir}: "lint:fix" must be "${LINT_FIX}"`);
    }
  }
  return { problems, linted };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { problems, linted } = lintScriptProblems(dirname(fileURLToPath(import.meta.url)));
  if (linted === 0)
    problems.push('no workspace package carries an ESLint config; the scan read nothing');
  for (const problem of problems) console.error(`check:lint-scripts: ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(
    `check:lint-scripts: ${linted} ESLint packages carry lint:code and lint:fix, none a bare lint`,
  );
}
