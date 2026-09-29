import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { compiledCatalogs } from './catalogs.ts';

const SERVED = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', '_i18n');

describe('the catalogs the workerd tests serve', () => {
  it('are what ./build compiles from their sources now', () => {
    const expected = compiledCatalogs();
    const served = Object.fromEntries(readdirSync(SERVED).map((file) => [file, readFileSync(path.join(SERVED, file), 'utf8')]));
    expect(served, `rewrite test/workers/assets/_i18n from compiledCatalogs()`).toEqual(expected);
  });
});
