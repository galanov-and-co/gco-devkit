import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LINT_CODE, LINT_FIX, lintScriptProblems } from './check-lint-scripts.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const GOOD = { 'lint:code': LINT_CODE, 'lint:fix': LINT_FIX };
// Every flat-config file name ESLint 10 loads (eslint/lib/config/config-loader.js).
const CONFIG_NAMES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
];
const ROOTS = [];
after(() => {
  for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
});

/**
 * A throwaway workspace. `packages` maps a directory to { scripts, config }, where `config` is the ESLint config
 * file name to write, or absent for none. `rootScripts` are the root package.json's scripts.
 */
function workspace(packages, rootScripts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-lint-scripts-'));
  ROOTS.push(root);
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'root', scripts: rootScripts }));
  for (const [dir, { scripts, config }] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name: dir, scripts }));
    if (config) writeFileSync(join(root, dir, config), 'export default [];\n');
  }
  return root;
}

test('the real workspace names every ESLint package lint:code and lint:fix, and none lint', () => {
  const { problems, linted } = lintScriptProblems(ROOT);
  // Non-vacuity: the scan reached the 27 ESLint packages gco-devkit#1303 and #1304 left behind.
  assert.ok(linted >= 27, `expected at least 27 ESLint packages, read ${linted}`);
  assert.deepEqual(problems, []);
});

test('a conforming package passes', () => {
  const root = workspace({ 'packages/a': { scripts: GOOD, config: 'eslint.config.js' } });
  assert.deepEqual(lintScriptProblems(root), { problems: [], linted: 1 });
});

test('every ESLint config file name ESLint loads makes a package an ESLint package', () => {
  const packages = Object.fromEntries(
    CONFIG_NAMES.map((config, i) => [`packages/p${i}`, { scripts: {}, config }]),
  );
  const { problems, linted } = lintScriptProblems(workspace(packages));
  assert.equal(linted, CONFIG_NAMES.length);
  assert.deepEqual(
    problems,
    CONFIG_NAMES.flatMap((_, i) => [
      `packages/p${i}: "lint:code" must be "${LINT_CODE}"`,
      `packages/p${i}: "lint:fix" must be "${LINT_FIX}"`,
    ]),
  );
});

test('a file that only resembles an ESLint config does not', () => {
  const root = workspace({ 'packages/a': { scripts: {}, config: 'eslint.config.json' } });
  assert.deepEqual(lintScriptProblems(root), { problems: [], linted: 0 });
});

test('a bare lint script is refused, with or without an ESLint config', () => {
  const root = workspace({
    'packages/a': { scripts: { ...GOOD, lint: LINT_CODE }, config: 'eslint.config.js' },
    'packages/b': { scripts: { lint: 'tsc' } },
  });
  assert.deepEqual(lintScriptProblems(root).problems, [
    'packages/a: has a bare "lint" script; name the check-only script "lint:code"',
    'packages/b: has a bare "lint" script; name the check-only script "lint:code"',
  ]);
});

test('a bare lint script in the root package.json is refused', () => {
  const root = workspace(
    { 'packages/a': { scripts: GOOD, config: 'eslint.config.js' } },
    { lint: 'eslint .' },
  );
  assert.deepEqual(lintScriptProblems(root).problems, [
    'root package.json: has a bare "lint" script; name the check-only script "lint:code"',
  ]);
});

test('a missing or mutating lint:code, and a missing or wrong lint:fix, are refused', () => {
  const root = workspace({
    'packages/a': { scripts: { 'lint:fix': LINT_FIX }, config: 'eslint.config.js' },
    'packages/b': {
      scripts: { 'lint:code': 'eslint . --fix', 'lint:fix': LINT_FIX },
      config: 'eslint.config.js',
    },
    'packages/c': { scripts: { 'lint:code': LINT_CODE }, config: 'eslint.config.js' },
    'packages/d': {
      scripts: { 'lint:code': LINT_CODE, 'lint:fix': 'eslint .' },
      config: 'eslint.config.js',
    },
  });
  assert.deepEqual(lintScriptProblems(root).problems, [
    `packages/a: "lint:code" must be "${LINT_CODE}"`,
    `packages/b: "lint:code" must be "${LINT_CODE}"`,
    `packages/c: "lint:fix" must be "${LINT_FIX}"`,
    `packages/d: "lint:fix" must be "${LINT_FIX}"`,
  ]);
});

test('a package with no ESLint config needs no lint scripts', () => {
  const root = workspace({ 'packages/a': { scripts: { test: 'vitest' } } });
  assert.deepEqual(lintScriptProblems(root), { problems: [], linted: 0 });
});
