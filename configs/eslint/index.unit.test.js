/**
 * Import ordering must report and fix on the ESLint the package peers, and no
 * exported config may carry a rule key whose plugin it does not register
 * (gco-devkit#213). Run with `node --test`.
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

const EXPORTED = {
  baseJsConfig: [baseJsConfig, 'order.js'],
  baseTsConfig: [baseTsConfig, 'order.ts'],
  'createTsConfig()': [createTsConfig({}, FIXTURES), 'order.ts'],
  'createTestConfig()': [createTestConfig(localPlugin, {}, FIXTURES), 'order.ts'],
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
      .filter((rule) => !registered.includes(rule.slice(0, rule.lastIndexOf('/'))));
  }
  assert.deepStrictEqual(orphans, {
    baseJsConfig: [],
    baseTsConfig: [],
    'createTsConfig()': [],
    'createTestConfig()': [],
  });
});
