import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { ENVIRONMENT_CLASSES, environmentClass } from '../src/environments.js';

/**
 * The doctor ships as its own package and cannot read gco-devkit's `.github/` at run time, so it
 * holds a copy of the deploy reusables' environment mapping. The reusables read
 * `.github/actions/deploy-environment/environments.mjs`; this test fails when the two differ.
 */

const DEVKIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE = path.join(DEVKIT_ROOT, '.github/actions/deploy-environment/environments.mjs');

interface Source {
  ENVIRONMENT_CLASSES: Readonly<Record<string, string>>;
  environmentClass: (code: string) => string | undefined;
}

/** Every code either side classes, then the refusals: case variants, empty, and Object.prototype names. */
const PROBES: [string, string | undefined][] = [
  ['staging', 'staging'],
  ['stg', 'staging'],
  ['production', 'production'],
  ['prod', 'production'],
  ['dev', undefined],
  ['Prod', undefined],
  ['PRODUCTION', undefined],
  ['', undefined],
  ['constructor', undefined],
  ['toString', undefined],
  ['__proto__', undefined],
  ['hasOwnProperty', undefined],
];

describe('environment classes', () => {
  it("equal the deploy reusables' mapping, entry for entry", async () => {
    const source = (await import(pathToFileURL(SOURCE).href)) as Source;
    expect({ ...ENVIRONMENT_CLASSES }).toEqual({ ...source.ENVIRONMENT_CLASSES });
    expect(Object.keys(ENVIRONMENT_CLASSES)).toEqual(Object.keys(source.ENVIRONMENT_CLASSES));
  });

  it.each(PROBES)('class %j as %j on both sides', async (code, expected) => {
    const source = (await import(pathToFileURL(SOURCE).href)) as Source;
    expect(environmentClass(code)).toBe(expected);
    expect(source.environmentClass(code)).toBe(expected);
  });
});
