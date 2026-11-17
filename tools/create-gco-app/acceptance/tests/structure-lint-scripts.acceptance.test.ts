/**
 * structure — emitted script bodies, and the one config line that pairs
 * with them, which no other tier can see.
 *
 * Two conventions, both provable by reading the strings a `full-multi-stack`
 * scaffold emits, with no install and no Docker:
 *
 * 1. CI-lint hardening (Phase 8) — every ESLint component type ships a
 *    CHECK-ONLY `lint:code` (non-mutating, fails on any error OR warning) for
 *    CI, plus a separate `lint:fix` autofixer for local/AI dev + the pre-commit
 *    hook. The Go component keeps golangci-lint check-only and adds a
 *    `lint-fix` target for parity. The behavioral proofs (check-only fails on a
 *    violation; the hook autofixes+restages) live in the install-gated run tiers
 *    (`run-*-checks`, `run-lefthook`).
 *
 * 2. The VRT container invocation — `vrt:check` / `vrt:update` must pin
 *    `--platform=linux/amd64`, must NOT use `--network=host`, and must keep
 *    `--ipc=host`, and must run as the caller (`--user`, gco-devkit#1306). This
 *    has no other home: the pin is invisible to
 *    `run-frontend-checks` **by construction**, because that tier bootstraps its
 *    own baselines with `vrt:update` before checking — both sides move together,
 *    so an unpinned run compares arm64 against arm64 and passes. Only the
 *    committed baselines of a real project can detect the drift, and the suite
 *    has none. Reading the emitted string is therefore the only standing guard,
 *    and the mistake it inverts on is one that has already been made: the
 *    emitted repo was fixed and the template left behind.
 *
 * Render-only (no install) — asserts the emitted script/target/config STRINGS
 * in a `full-multi-stack` scaffold (all ESLint types + Go + e2e + 2 frontends).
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

/**
 * The set-but-empty guard. `docker run -e PREVIEW_PORT` forwards the variable
 * when the host has it set-but-empty (as `vars.X || ''` in a workflow yields),
 * and `Number('')` is 0 — so with `??` the fallback never fires and every test
 * navigates to `localhost:0`, which Chromium refuses (`net::ERR_UNSAFE_PORT`).
 * Measured on `gco-iam`: 4 passed with `||`, 4 failed with `??`, same command.
 */
const PREVIEW_PORT_FALLBACK = "const PREVIEW_PORT = Number(process.env['PREVIEW_PORT'] || 4321);";

interface Pkg {
  scripts?: Record<string, string>;
}

let scaffold: GeneratedScaffold;

beforeAll(async () => {
  scaffold = await generateViaCreate(getScenario('full-multi-stack'), {
    generateLockfile: false,
  });
});

afterAll(async () => {
  if (scaffold) await cleanupDir(scaffold.scenarioDir);
});

describe('structure — CI-lint hardening: check-only lint:code + lint:fix (Phase 8) [structure]', () => {
  // Every ESLint surface: the two frontends, the two workers, the two mobile
  // apps, and the e2e workspace.
  const eslintDirs: { label: string; dir: string }[] = [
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

  for (const name of ['server', 'worker']) {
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

describe('structure — VRT container invocation: amd64 pin, no host networking [structure]', () => {
  for (const name of ['main', 'admin']) {
    const label = `frontend/${name}`;

    it(`${label}: vrt:check / vrt:update pin linux/amd64 and keep their own netns`, async () => {
      const pkg = (await readJsonFile(
        scaffold.projectDir,
        path.join(frontendDir(name), 'package.json'),
      )) as Pkg;
      const scripts = pkg.scripts ?? {};

      for (const script of ['vrt:check', 'vrt:update']) {
        const body = scripts[script];
        expect(body, `${label} ${script} must exist`).toBeTypeOf('string');

        // An exact release tag: `docker run` never re-pulls a floating tag it
        // already holds, so `:v2` would stay at whatever release a machine pulled first.
        expect(
          body,
          `${label} ${script} must use an exact VRT runner release of major 2`,
        ).toMatch(/ghcr\.io\/galanov-and-co\/vrt-runner:v2\.\d+\.\d+ /);

        // One baseline set is correct for exactly one architecture, and the
        // snapshot filename records only the OS — so an unpinned run on Apple
        // Silicon renders arm64 against amd64 baselines.
        expect(body, `${label} ${script} must pin the baseline architecture`).toContain(
          '--platform=linux/amd64',
        );
        // Host networking puts `serve`'s bind on the HOST's port, so two
        // checkouts running VRT at once collide on one port.
        expect(body, `${label} ${script} must not use host networking`).not.toContain(
          '--network=host',
        );
        // Chromium exhausts a container's default /dev/shm.
        expect(body, `${label} ${script} must keep --ipc=host`).toContain('--ipc=host');
        // On a Linux host a root container leaves root-owned `.vrt/` and
        // baselines in the user's repo (gco-devkit#1306).
        expect(body, `${label} ${script} must run the container as the caller`).toContain(
          '--user "$(id -u):$(id -g)"',
        );
      }
    });

    it(`${label}: the emitted VRT config falls back on a set-but-empty PREVIEW_PORT`, async () => {
      const config = await readFile(
        path.join(scaffold.projectDir, frontendDir(name), 'playwright.vrt.config.ts'),
        'utf-8',
      );
      expect(config, `${label} playwright.vrt.config.ts port fallback`).toContain(
        PREVIEW_PORT_FALLBACK,
      );
    });
  }
});
