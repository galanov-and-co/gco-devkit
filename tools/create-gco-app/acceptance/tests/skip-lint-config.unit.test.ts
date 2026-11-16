/**
 * The skip lint is on where it has to be: the package's ESLint config puts
 * `acceptance/no-skips` at error for the acceptance and contract files, and for
 * the shared modules acceptance files register tests from. The
 * rule's own cases (skip-lint.unit.test.ts) prove nothing if the config stops
 * applying it, or lets an `eslint-disable` comment turn it off.
 */

import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

describe('the ESLint config', () => {
  it.each([
    'acceptance/tests/structure-compose-config.acceptance.test.ts',
    'acceptance/tests/run-worker-checks.acceptance.test.ts',
    'acceptance/tests/run-lefthook.acceptance.shared.ts',
    'acceptance/tests/devkit-deploy-door.contract.test.ts',
  ])('applies acceptance/no-skips at error to %s', async (file) => {
    const eslint = new ESLint({ cwd: PACKAGE_ROOT });
    const config = (await eslint.calculateConfigForFile(path.join(PACKAGE_ROOT, file))) as {
      rules?: Record<string, unknown>;
    };
    const setting = config.rules?.['acceptance/no-skips'];
    expect(Array.isArray(setting) ? setting[0] : setting).toBe(2);
  });

  it('ignores an eslint-disable comment in an acceptance file', async () => {
    const file = path.join(PACKAGE_ROOT, 'acceptance/tests/structure-compose-config.acceptance.test.ts');
    // Under CI=true typescript-eslint infers a single run and parses the file as it is on disk,
    // not the text given here; turning the inference off lints this text.
    const eslint = new ESLint({
      cwd: PACKAGE_ROOT,
      overrideConfig: {
        languageOptions: { parserOptions: { disallowAutomaticSingleRunInference: true } },
      },
    });
    const [result] = await eslint.lintText(
      "import { it } from 'vitest';\n// eslint-disable-next-line acceptance/no-skips\nit.skip('x', () => {});\n",
      { filePath: file },
    );
    expect(result?.messages.filter((m) => m.ruleId === 'acceptance/no-skips')).toHaveLength(1);
  }, 30_000);
});
