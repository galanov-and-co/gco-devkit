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

describe('environment classes', () => {
  it("equal the deploy reusables' mapping, entry for entry", async () => {
    const source = (await import(pathToFileURL(SOURCE).href)) as Source;
    expect({ ...ENVIRONMENT_CLASSES }).toEqual({ ...source.ENVIRONMENT_CLASSES });
    expect(Object.keys(ENVIRONMENT_CLASSES)).toEqual(Object.keys(source.ENVIRONMENT_CLASSES));
  });

  it('map stg and prod to the two classes, keep the class names, and know nothing else', () => {
    expect(environmentClass('stg')).toBe('staging');
    expect(environmentClass('staging')).toBe('staging');
    expect(environmentClass('prod')).toBe('production');
    expect(environmentClass('production')).toBe('production');
    for (const code of ['dev', 'Prod', 'PRODUCTION', '', 'constructor', 'toString']) {
      expect(environmentClass(code)).toBeUndefined();
    }
  });
});
