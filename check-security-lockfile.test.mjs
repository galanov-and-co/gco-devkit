import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateWorkspace } from './check-maturity-gate.mjs';

const workspace = (entries) =>
  `minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n${entries.map((e) => `  - "${e}"`).join('\n')}\noverrides:\n  devalue: 5.9.3\n`;
const IMPORT_X = 'eslint-plugin-import-x@4.18.1';
const baseEntries = ['@galanov-and-co/*', IMPORT_X];

test('maturity guard admits the first-party glob and exact third-party versions', () => {
  for (const entries of [
    ['@galanov-and-co/*'],
    baseEntries,
    ['@galanov-and-co/*', '@scope/pkg@1.2.3-rc.1', 'webpack@4.47.0 || 5.102.1'],
  ]) {
    assert.deepEqual(validateWorkspace(workspace(entries)), entries);
  }
});

test('maturity guard refuses globs, bare names and ranges, and a missing first-party glob', () => {
  for (const entry of ['@expo/*', 'eslint-plugin-import-x', 'minimatch@^11.0.10', 'react-native-*@1.0.0']) {
    assert.throws(
      () => validateWorkspace(workspace(['@galanov-and-co/*', entry])),
      (error) => error.status === 1 && error.message.includes(`extra [${entry}]`),
    );
  }
  assert.throws(() => validateWorkspace(workspace([IMPORT_X])), /missing \[@galanov-and-co\/\*\]/);
});

test('maturity guard fails closed on malformed or duplicate policy keys', () => {
  assert.throws(
    () => validateWorkspace('minimumReleaseAgeExclude:\n  - "@galanov-and-co/*"\n'),
    /minimumReleaseAge must be exactly/,
  );
  assert.throws(
    () =>
      validateWorkspace(
        workspace(baseEntries).replace('overrides:', 'minimumReleaseAgeExclude: []\noverrides:'),
      ),
    /exactly one top-level/,
  );
  assert.throws(
    () => validateWorkspace(workspace(baseEntries).replace(`  - "${IMPORT_X}"`, `  - [${IMPORT_X}]`)),
    /cannot parse/,
  );
  assert.throws(() => validateWorkspace(workspace([...baseEntries, IMPORT_X])), /duplicates/);
});
