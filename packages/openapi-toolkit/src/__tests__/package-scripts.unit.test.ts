/**
 * Guard for the CI path gco-devkit#239 turned on, read off this package's own
 * `package.json`.
 *
 * devkit-ci.yml runs each package's `test` script. Here that script was a bare
 * `vitest run`, which loads `vitest.config.ts` and reaches `vitest.unit.config.ts`
 * only as a PROJECT, where its root-only `coverage` thresholds are inert; and
 * `test:unit` omitted `--coverage`, so no path enforced the 90 % floor at all.
 * What makes the floor and the skip gate apply in CI is this chain of scripts:
 * `test` → `test:all` → `test:unit` (the unit config as root, with `--coverage`)
 * and `test:integration` (the integration config as root). What each of those
 * configs resolves to is asserted by `vitest-resolved-budgets.integration.test.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

const scripts = (
  JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  }
).scripts;

describe('the test scripts CI runs (gco-devkit#239)', () => {
  it('`test` runs `test:all`, not a bare `vitest run`', () => {
    expect(scripts?.['test']).toBe('pnpm test:all');
  });

  it('`test:all` runs both scoped scripts', () => {
    expect(scripts?.['test:all']).toBe('pnpm test:unit && pnpm test:integration');
  });

  it('`test:unit` loads the unit config as root and passes `--coverage`', () => {
    expect(scripts?.['test:unit']).toBe('vitest run --config vitest.unit.config.ts --coverage');
  });

  it('`test:integration` loads the integration config as root', () => {
    expect(scripts?.['test:integration']).toBe('vitest run --config vitest.integration.config.ts');
  });
});
