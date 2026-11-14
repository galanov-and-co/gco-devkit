/**
 * The skip lint is on where it has to be: the package's ESLint config puts
 * `acceptance/no-skips` at error for the acceptance and contract files. The
 * rule's own cases (skip-lint.unit.test.ts) prove nothing if the config stops
 * applying it.
 */

import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

describe('the ESLint config', () => {
  it.each([
    'acceptance/tests/t1-compose-config.acceptance.test.ts',
    'acceptance/tests/t3-worker-checks.acceptance.test.ts',
    'acceptance/tests/devkit-deploy-door.contract.test.ts',
  ])('applies acceptance/no-skips at error to %s', async (file) => {
    const eslint = new ESLint({ cwd: PACKAGE_ROOT });
    const config = (await eslint.calculateConfigForFile(path.join(PACKAGE_ROOT, file))) as {
      rules?: Record<string, unknown>;
    };
    const setting = config.rules?.['acceptance/no-skips'];
    expect(Array.isArray(setting) ? setting[0] : setting).toBe(2);
  });
});
