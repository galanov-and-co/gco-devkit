import assert from 'node:assert/strict';
import { test } from 'node:test';

import { temporaryExceptions, validateWorkspace } from './check-maturity-gate.mjs';

const workspace = (entries) =>
  `minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n${entries.map((e) => `  - "${e}"`).join('\n')}\noverrides:\n  devalue: 5.9.3\n`;
const IMPORT_X = 'eslint-plugin-import-x@4.18.1';
const baseEntries = ['@galanov-and-co/*', IMPORT_X];
const beforeMaturity = Date.parse('2026-11-12T00:00:00Z');
// A fixture exception with its own fixed instant, so the expiry logic is tested apart from the shipped list.
const temporary = new Map([[IMPORT_X, Date.parse('2026-11-16T05:09:07Z')]]);
const validate = (source, now) => validateWorkspace(source, now, temporary);

test('maturity guard permits early removal of the temporary exception', () => {
  for (const entries of [['@galanov-and-co/*'], baseEntries]) {
    assert.deepEqual(validate(workspace(entries), beforeMaturity), entries);
  }
});

test('maturity guard accepts only the reviewed exact entries before maturity', () => {
  assert.deepEqual(validate(workspace(baseEntries), beforeMaturity), baseEntries);
  assert.throws(
    () => validate(workspace([...baseEntries, '@expo/*']), beforeMaturity),
    /extra \[@expo\/\*\]/,
  );
  assert.throws(
    () =>
      validate(workspace(['@galanov-and-co/*', 'eslint-plugin-import-x@4.18.0']), beforeMaturity),
    /extra \[eslint-plugin-import-x@4\.18\.0\]/,
  );
  assert.throws(
    () => validate(workspace(baseEntries.slice(1)), beforeMaturity),
    /missing \[@galanov-and-co\/\*\]/,
  );
});

test('maturity guard refuses the exception once it matures', () => {
  assert.deepEqual(
    validate(workspace(baseEntries), Date.parse('2026-11-16T05:09:06Z')),
    baseEntries,
  );
  assert.throws(
    () => validate(workspace(baseEntries), Date.parse('2026-11-16T05:09:07Z')),
    /eslint-plugin-import-x@4\.18\.1 matured/,
  );
  assert.deepEqual(validate(workspace(['@galanov-and-co/*']), Date.parse('2026-11-17T00:00:00Z')), [
    '@galanov-and-co/*',
  ]);
});

test('maturity guard fails closed on malformed or duplicate policy keys', () => {
  assert.throws(
    () => validate('minimumReleaseAgeExclude:\n  - "@galanov-and-co/*"\n'),
    /minimumReleaseAge must be exactly/,
  );
  assert.throws(
    () =>
      validate(
        workspace(baseEntries).replace('overrides:', 'minimumReleaseAgeExclude: []\noverrides:'),
      ),
    /exactly one top-level/,
  );
  assert.throws(
    () => validate(workspace(baseEntries).replace(`  - "${IMPORT_X}"`, `  - [${IMPORT_X}]`)),
    /cannot parse/,
  );
});

test('maturity guard stops without a verdict on an unparseable instant', () => {
  const typo = new Map([[IMPORT_X, Date.parse('2026-11-31T25:00:00Z')]]);
  for (const entries of [['@galanov-and-co/*'], baseEntries]) {
    assert.throws(
      () => validateWorkspace(workspace(entries), beforeMaturity, typo),
      (error) => error.status === 2 && /unparseable maturity instant/.test(error.message),
    );
  }
});

test('the shipped exception list is empty, so a retired exact entry is refused', () => {
  assert.equal(temporaryExceptions.size, 0);
  assert.deepEqual(validateWorkspace(workspace(['@galanov-and-co/*'])), ['@galanov-and-co/*']);
  assert.throws(
    () => validateWorkspace(workspace(['@galanov-and-co/*', 'minimatch@11.0.10'])),
    /extra \[minimatch@11\.0\.10\]/,
  );
});
