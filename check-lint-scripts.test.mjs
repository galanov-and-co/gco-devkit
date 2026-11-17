import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LINT_CODE, LINT_FIX, lintScriptProblems } from './check-lint-scripts.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const GOOD = { 'lint:code': LINT_CODE, 'lint:fix': LINT_FIX };
const ROOTS = [];
after(() => {
  for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
});

/** A throwaway workspace: `packages` maps a directory to { scripts, eslint } (eslint: write an eslint.config.js). */
function workspace(packages) {
  const root = mkdtempSync(join(tmpdir(), 'check-lint-scripts-'));
  ROOTS.push(root);
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n');
  for (const [dir, { scripts, eslint }] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name: dir, scripts }));
    if (eslint) writeFileSync(join(root, dir, 'eslint.config.js'), 'export default [];\n');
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
  const root = workspace({ 'packages/a': { scripts: GOOD, eslint: true } });
  assert.deepEqual(lintScriptProblems(root), { problems: [], linted: 1 });
});

test('a bare lint script is refused, with or without an ESLint config', () => {
  const root = workspace({
    'packages/a': { scripts: { ...GOOD, lint: LINT_CODE }, eslint: true },
    'packages/b': { scripts: { lint: 'tsc' }, eslint: false },
  });
  assert.deepEqual(lintScriptProblems(root).problems, [
    'packages/a: has a bare "lint" script; name the check-only script "lint:code"',
    'packages/b: has a bare "lint" script; name the check-only script "lint:code"',
  ]);
});

test('a missing or mutating lint:code, and a missing lint:fix, are refused', () => {
  const root = workspace({
    'packages/a': { scripts: { 'lint:fix': LINT_FIX }, eslint: true },
    'packages/b': {
      scripts: { 'lint:code': 'eslint . --fix', 'lint:fix': LINT_FIX },
      eslint: true,
    },
    'packages/c': { scripts: { 'lint:code': LINT_CODE }, eslint: true },
  });
  assert.deepEqual(lintScriptProblems(root).problems, [
    `packages/a: "lint:code" must be "${LINT_CODE}"`,
    `packages/b: "lint:code" must be "${LINT_CODE}"`,
    `packages/c: "lint:fix" must be "${LINT_FIX}"`,
  ]);
});

test('a package with no ESLint config needs no lint scripts', () => {
  const root = workspace({ 'packages/a': { scripts: { test: 'vitest' }, eslint: false } });
  assert.deepEqual(lintScriptProblems(root), { problems: [], linted: 0 });
});
