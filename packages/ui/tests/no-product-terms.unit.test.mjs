/**
 * The package carries no product's concepts or copy: it is the look every app of the bundle shares, so a word that
 * belongs to one product fails the build wherever it appears in the package's files.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PACKAGE } from './build-css.mjs';

/** Terms of the product the look was extracted from: its name, its tenants, its cloud and its usage concepts. */
const TERMS = [
  'freerun',
  'tenant',
  'oracle',
  'ocpu',
  'runs-on',
  'allowance',
  'dashboard',
  'github actions',
  'usage bar',
];
const PATTERN = new RegExp(`\\b(${TERMS.join('|')})\\b`, 'i');
const SELF = fileURLToPath(import.meta.url);
const SKIP = new Set(['node_modules', '.build', '.vrt']);

/** Every text file of the package, this test excepted. */
function* textFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* textFiles(path);
    else if (path !== SELF && !/\.(woff2|png)$/.test(entry.name)) yield path;
  }
}

test('no file of the package names a product term', () => {
  const files = [...textFiles(PACKAGE)];
  assert.ok(
    files.some((file) => file.endsWith('utilities.css')),
    'the search reached no source file',
  );
  const hits = files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) =>
        PATTERN.test(line) ? [`${relative(PACKAGE, file)}:${i + 1}: ${line.trim()}`] : [],
      ),
  );
  assert.deepEqual(hits, []);
});
