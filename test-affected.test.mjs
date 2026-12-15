import assert from 'node:assert/strict';
import { test } from 'node:test';

import { selection } from './test-affected.mjs';

const SINCE = ['--filter', '...[abc]'];

test('a package change runs it and its dependents, its lockfile change included', () => {
  assert.deepEqual(selection(['packages/i18n/src/index.ts'], 'abc'), SINCE);
  assert.deepEqual(selection(['packages/i18n/package.json', 'pnpm-lock.yaml'], 'abc'), SINCE);
});

test('a lockfile or catalog change with no package.json change runs every suite', () => {
  assert.deepEqual(selection(['pnpm-lock.yaml'], 'abc'), ['-r']);
  assert.deepEqual(selection(['pnpm-workspace.yaml', 'packages/i18n/src/index.ts'], 'abc'), ['-r']);
});

test("a template's catalog is create-gco-app's, not the workspace's", () => {
  assert.deepEqual(selection(['tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml'], 'abc'), SINCE);
});
