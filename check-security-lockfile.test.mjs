import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateWorkspace } from './check-maturity-gate.mjs';
import { validateZod4 } from './check-zod4-lockfile.mjs';

const workspace = (entries) =>
  `minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n${entries.map((e) => `  - "${e}"`).join('\n')}\noverrides:\n  devalue: 5.9.3\n`;
const baseEntries = ['@galanov-and-co/*', 'fast-uri@3.1.9', 'body-parser@2.4.0'];
const lockfile = (versions) =>
  `lockfileVersion: '9.0'\npackages:\n${versions.map((v) => `  zod@${v}:\n    resolution: {integrity: fixture}`).join('\n')}\nsnapshots:\n`;

test('maturity guard permits early removal of either temporary exception', () => {
  const beforeMaturity = Date.parse('2026-10-24T00:00:00Z');
  for (const entries of [
    ['@galanov-and-co/*'],
    ['@galanov-and-co/*', 'fast-uri@3.1.9'],
    ['@galanov-and-co/*', 'body-parser@2.4.0'],
    baseEntries,
  ]) {
    assert.deepEqual(validateWorkspace(workspace(entries), beforeMaturity), entries);
  }
});

test('maturity guard accepts only the reviewed exact entries before maturity', () => {
  assert.deepEqual(
    validateWorkspace(workspace(baseEntries), Date.parse('2026-10-24T00:00:00Z')),
    baseEntries,
  );
  assert.throws(
    () =>
      validateWorkspace(workspace([...baseEntries, '@expo/*']), Date.parse('2026-10-24T00:00:00Z')),
    /extra \[@expo\/\*\]/,
  );
  assert.throws(
    () => validateWorkspace(workspace(baseEntries.slice(1)), Date.parse('2026-10-24T00:00:00Z')),
    /missing \[@galanov-and-co\/\*\]/,
  );
});

test('maturity guard expires each exception separately', () => {
  assert.throws(
    () => validateWorkspace(workspace(baseEntries), Date.parse('2026-10-26T23:05:26Z')),
    /fast-uri@3.1.9 matured/,
  );
  assert.deepEqual(
    validateWorkspace(
      workspace(['@galanov-and-co/*', 'body-parser@2.4.0']),
      Date.parse('2026-10-27T00:00:00Z'),
    ),
    ['@galanov-and-co/*', 'body-parser@2.4.0'],
  );
  assert.throws(
    () =>
      validateWorkspace(
        workspace(['@galanov-and-co/*', 'body-parser@2.4.0']),
        Date.parse('2026-10-29T11:39:38Z'),
      ),
    /body-parser@2.4.0 matured/,
  );
  assert.deepEqual(
    validateWorkspace(workspace(['@galanov-and-co/*']), Date.parse('2026-10-30T00:00:00Z')),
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
        workspace(baseEntries).replace('  - "fast-uri@3.1.9"', '  - [fast-uri@3.1.9]'),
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
