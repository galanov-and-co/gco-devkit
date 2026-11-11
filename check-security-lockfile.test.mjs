import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateWorkspace } from './check-maturity-gate.mjs';
import { validateZod4 } from './check-zod4-lockfile.mjs';

const workspace = (entries) =>
  `minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n${entries.map((e) => `  - "${e}"`).join('\n')}\noverrides:\n  devalue: 5.9.3\n`;
const IMPORT_X = 'eslint-plugin-import-x@4.18.1';
const baseEntries = ['@galanov-and-co/*', IMPORT_X];
const beforeMaturity = Date.parse('2026-11-12T00:00:00Z');
const lockfile = (versions) =>
  `lockfileVersion: '9.0'\npackages:\n${versions.map((v) => `  zod@${v}:\n    resolution: {integrity: fixture}`).join('\n')}\nsnapshots:\n`;

test('maturity guard permits early removal of the temporary exception', () => {
  for (const entries of [['@galanov-and-co/*'], baseEntries]) {
    assert.deepEqual(validateWorkspace(workspace(entries), beforeMaturity), entries);
  }
});

test('maturity guard accepts only the reviewed exact entries before maturity', () => {
  assert.deepEqual(validateWorkspace(workspace(baseEntries), beforeMaturity), baseEntries);
  assert.throws(
    () => validateWorkspace(workspace([...baseEntries, '@expo/*']), beforeMaturity),
    /extra \[@expo\/\*\]/,
  );
  assert.throws(
    () => validateWorkspace(workspace(['@galanov-and-co/*', 'eslint-plugin-import-x@4.18.0']), beforeMaturity),
    /extra \[eslint-plugin-import-x@4\.18\.0\]/,
  );
  assert.throws(
    () => validateWorkspace(workspace(baseEntries.slice(1)), beforeMaturity),
    /missing \[@galanov-and-co\/\*\]/,
  );
});

test('maturity guard refuses the exception once it matures', () => {
  assert.deepEqual(
    validateWorkspace(workspace(baseEntries), Date.parse('2026-11-16T05:09:06Z')),
    baseEntries,
  );
  assert.throws(
    () => validateWorkspace(workspace(baseEntries), Date.parse('2026-11-16T05:09:07Z')),
    /eslint-plugin-import-x@4\.18\.1 matured/,
  );
  assert.deepEqual(
    validateWorkspace(workspace(['@galanov-and-co/*']), Date.parse('2026-11-17T00:00:00Z')),
    ['@galanov-and-co/*'],
  );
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
    () =>
      validateWorkspace(
        workspace(baseEntries).replace(`  - "${IMPORT_X}"`, `  - [${IMPORT_X}]`),
      ),
    /cannot parse/,
  );
});

test('Zod guard accepts patched 4.x and the separate 3.x path', () => {
  assert.deepEqual(validateZod4(lockfile(['3.25.76', '4.6.6', '4.6.7'])), ['4.6.6', '4.6.7']);
});

test('Zod guard rejects vulnerable 4.x and fails closed on unreadable graph', () => {
  assert.throws(
    () => validateZod4(lockfile(['3.25.76', '4.4.3', '4.6.7'])),
    /below patched Zod 4.6.6/,
  );
  assert.throws(() => validateZod4(lockfile(['3.25.76'])), /no resolved Zod 4/);
  assert.throws(() => validateZod4(lockfile(['4.6.7-rc.1'])), /unrecognized Zod package key/);
});
