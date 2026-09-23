/**
 * Import ordering must report and fix on the ESLint the package peers, with its
 * options intact, and no exported lint config may carry a rule key whose plugin it
 * does not register (gco-devkit#213). Run with `node --test`.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { ESLint } from 'eslint';
import { defineConfig } from 'eslint/config';

import {
  baseJsConfig,
  baseTsConfig,
  createTestConfig,
  createTsConfig,
} from './index.js';

const FIXTURES = path.join(import.meta.dirname, 'test-fixtures');

const localPlugin = {
  rules: { 'test-filename-pattern': { create: () => ({}) } },
};

const ORDER_MESSAGES = [
  {
    ruleId: 'import-x/order',
    line: 1,
    column: 1,
    message: 'There should be at least one empty line between import groups',
  },
  {
    ruleId: 'import-x/order',
    line: 2,
    column: 1,
    message: '`node:path` import should occur before import of `./b.js`',
  },
];

const FIXED_SOURCE =
  "import path from 'node:path';\n\nimport { b } from './b.js';\n\nexport { b, path };\n";

function eslintFor(config, options = {}) {
  return new ESLint({
    cwd: FIXTURES,
    overrideConfigFile: true,
    overrideConfig: defineConfig([config]),
    ...options,
  });
}

async function lintFixture(eslint, name) {
  const filePath = path.join(FIXTURES, name);
  const code = await readFile(filePath, 'utf8');
  return eslint.lintText(code, { filePath });
}

function shape(messages) {
  return messages.map(({ ruleId, line, column, message }) => ({
    ruleId,
    line,
    column,
    message,
  }));
}

test('(a) baseJsConfig reports the out-of-order block instead of throwing', async () => {
  const [result] = await lintFixture(eslintFor(baseJsConfig), 'order.js');
  assert.deepStrictEqual(shape(result.messages), ORDER_MESSAGES);
});

test('(b) createTsConfig reports the out-of-order block instead of throwing', async () => {
  const [result] = await lintFixture(
    eslintFor(createTsConfig({}, FIXTURES)),
    'order.ts',
  );
  assert.deepStrictEqual(shape(result.messages), ORDER_MESSAGES);
});

test('(c) the fixer reorders the block', async () => {
  const [result] = await lintFixture(
    eslintFor(baseJsConfig, { fix: true }),
    'order.js',
  );
  assert.deepStrictEqual(result.output, FIXED_SOURCE);
});

// Same-group pairs out of alphabetical order: the builtins pin `alphabetize`, and
// `./Zed.js` above `./alpha.js` pins `caseInsensitive` (case-sensitive order puts `Z` first).
const ALPHA_MESSAGES = [
  {
    ruleId: 'import-x/order',
    line: 2,
    column: 1,
    message: '`node:fs` import should occur before import of `node:path`',
  },
  {
    ruleId: 'import-x/order',
    line: 5,
    column: 1,
    message: '`./alpha.js` import should occur before import of `./Zed.js`',
  },
];

const ALPHA_FIXED_SOURCE =
  "import fs from 'node:fs';\nimport path from 'node:path';\n\nimport { a } from './alpha.js';\nimport { z } from './Zed.js';\n\nexport { a, fs, path, z };\n";

test('(e) baseJsConfig reports same-group imports out of case-insensitive order', async () => {
  const [result] = await lintFixture(eslintFor(baseJsConfig), 'alpha.js');
  assert.deepStrictEqual(shape(result.messages), ALPHA_MESSAGES);
});

test('(f) the fixer alphabetizes within a group', async () => {
  const [result] = await lintFixture(
    eslintFor(baseJsConfig, { fix: true }),
    'alpha.js',
  );
  assert.deepStrictEqual(result.output, ALPHA_FIXED_SOURCE);
});

// prettierConfig is exported but excluded: eslint-config-prettier only sets rules
// `off`, deliberately across plugins it does not register, and ESLint accepts an
// `off` key for an unregistered plugin.
const EXPORTED = {
  baseJsConfig: [baseJsConfig, 'order.js'],
  baseTsConfig: [baseTsConfig, 'order.ts'],
  'createTsConfig()': [createTsConfig({}, FIXTURES), 'order.ts'],
  'createTestConfig()': [
    createTestConfig(localPlugin, {}, FIXTURES),
    'order.ts',
  ],
};

test('(d) no exported config names a rule of a plugin it does not register', async () => {
  assert.deepStrictEqual(Object.keys(EXPORTED), [
    'baseJsConfig',
    'baseTsConfig',
    'createTsConfig()',
    'createTestConfig()',
  ]);
  const orphans = {};
  for (const [name, [config, fixture]] of Object.entries(EXPORTED)) {
    const resolved = await eslintFor(config).calculateConfigForFile(
      path.join(FIXTURES, fixture),
    );
    const registered = Object.keys(resolved.plugins ?? {});
    orphans[name] = Object.keys(resolved.rules)
      .filter((rule) => rule.includes('/'))
      .filter(
        (rule) => !registered.includes(rule.slice(0, rule.lastIndexOf('/'))),
      );
  }
  assert.deepStrictEqual(orphans, {
    baseJsConfig: [],
    baseTsConfig: [],
    'createTsConfig()': [],
    'createTestConfig()': [],
  });
});
