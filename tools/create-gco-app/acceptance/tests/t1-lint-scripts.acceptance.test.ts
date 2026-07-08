/**
 * T1 structural — CI-lint hardening convention (Phase 8).
 *
 * Every ESLint component type must ship a CHECK-ONLY `lint:code` (non-mutating,
 * fails on any error OR warning) for CI, plus a separate `lint:fix` autofixer
 * for local/AI dev + the pre-commit hook. The Go component keeps golangci-lint
 * check-only and adds a `lint-fix` target for parity.
 *
 * Render-only (no install) — asserts the emitted script/target STRINGS in a
 * `full-multi-stack` scaffold (all ESLint types + Go + e2e present). The
 * behavioral proofs (check-only fails on a violation; the hook autofixes+
 * restages) live in the install-gated T3 tiers (`t3-*-checks`, `t3-lefthook`).
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  frontendDir,
  generateViaCreate,
  getScenario,
  goDir,
  mobileDir,
  readJsonFile,
  workerDir,
  type GeneratedScaffold,
} from '../harness/index.js';

const CHECK_ONLY = 'eslint . --max-warnings 0';
const FIX = 'eslint . --fix';

interface Pkg {
  scripts?: Record<string, string>;
}

describe('T1 — CI-lint hardening: check-only lint:code + lint:fix (Phase 8) [T1]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    scaffold = await generateViaCreate(getScenario('full-multi-stack'), {
      generateLockfile: false,
    });
  });

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  // Every ESLint surface: the two frontends, the two workers, the two mobile
  // apps, and the e2e workspace.
  const eslintDirs: Array<{ label: string; dir: string }> = [
    { label: 'frontend/main', dir: frontendDir('main') },
    { label: 'frontend/admin', dir: frontendDir('admin') },
    { label: 'worker/api', dir: workerDir('api') },
    { label: 'worker/edge', dir: workerDir('edge') },
    { label: 'mobile/rider', dir: mobileDir('rider') },
    { label: 'mobile/driver', dir: mobileDir('driver') },
    { label: 'e2e', dir: 'e2e' },
  ];

  for (const { label, dir } of eslintDirs) {
    it(`${label}: lint:code is check-only and lint:fix autofixes`, async () => {
      const pkg = (await readJsonFile(
        scaffold.projectDir,
        path.join(dir, 'package.json'),
      )) as Pkg;
      const scripts = pkg.scripts ?? {};
      expect(scripts['lint:code'], `${label} lint:code`).toBe(CHECK_ONLY);
      expect(scripts['lint:fix'], `${label} lint:fix`).toBe(FIX);
    });
  }

  for (const name of ['api', 'worker']) {
    it(`go/${name}: Makefile keeps lint check-only and adds a lint-fix target`, async () => {
      const makefile = await readFile(
        path.join(scaffold.projectDir, goDir(name), 'Makefile'),
        'utf-8',
      );
      // Check-only lint target: `golangci-lint run` with NO `--fix`.
      expect(makefile).toMatch(/^lint:.*\n\tgolangci-lint run(?! .*--fix)/m);
      // Autofix parity target.
      expect(makefile).toMatch(/^lint-fix:/m);
      expect(makefile).toMatch(/golangci-lint run --fix/);
    });
  }
});
