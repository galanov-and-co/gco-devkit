/**
 * T3 — e2e package checks (execution plan §6.2, §6.3 e2e rows, §6.4).
 *
 * Covers the §6.3 e2e rows:
 *
 *  | check               | positive + no-op proof              | negative        |
 *  |---------------------|-------------------------------------|-----------------|
 *  | format:check        | runs; files > 0                     | mis-indent      |
 *  | lint:code           | runs; files-linted > 0              | no-debugger     |
 *  | test:e2e (smoke)    | `@smoke`-tagged count > 0 (F7 bug)  | broken endpoint |
 *
 * §6.4 — `test:e2e:smoke` is the F7 bug surface: a `--grep @smoke` that matches
 * ZERO tests is a silent no-op. The §6.4 rule mandates parsing the Playwright
 * JSON reporter and asserting the `@smoke` count > 0.
 *
 * THE SMOKE TEST + LIVE STACK. The smoke test (`smoke.e2e.test.ts`) probes
 * health endpoints of a RUNNING stack — it needs `stack:up` (Docker). Bringing
 * the whole stack up reliably in CI is the heaviest T3 operation; this file:
 *  - ALWAYS asserts the F7 fix structurally — the smoke test SELECTS ≥1
 *    `@smoke` test (`playwright test --grep @smoke --list` parses the spec
 *    inventory WITHOUT a live stack) — this is the durable F7 regression guard.
 *  - the LIVE smoke run + the Phase-3 "broken endpoint" negative are gated on
 *    Docker and deferred to the nightly job when the stack cannot be raised.
 *
 * §6.3 e2e `format:check`/`lint:*` are T2/T3 — here run as full T3 three-phase.
 */

import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countEslintFiles,
  countPlaywrightTests,
  generateViaCreate,
  getScenario,
  liveStackProjectName,
  mutations,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  runCommand,
  startLiveStack,
  stopLiveStack,
  Tier,
  withMutatedCopy,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);

/** Run an e2e-package script; never throws. */
function e2eScript(
  scaffold: GeneratedScaffold,
  script: string,
  args: string[] = [],
  timeout = 6 * 60_000,
) {
  return runCommand('pnpm', ['run', script, ...args], {
    cwd: path.join(scaffold.projectDir, 'e2e'),
    timeout,
  });
}

/** Install a generated scaffold. */
async function install(scaffold: GeneratedScaffold): Promise<void> {
  const result = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: scaffold.projectDir,
    timeout: 12 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `e2e-checks install failed (exit ${result.exitCode}):\n` + result.output,
    );
  }
}

describe('T3 — e2e package checks (full-stack) [T3]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    // full-stack — the smoke test probes frontend + worker + go health.
    scaffold = await generateViaCreate(getScenario('full-stack'), {
      generateLockfile: true,
    });
    await install(scaffold);
  }, 20 * 60_000);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  // ── format:check ───────────────────────────────────────────────────────
  it.skipIf(gate.skip)(
    `format:check — passes on a clean e2e package [Phase 2] (${gate.reason})`,
    async () => {
      const result = await e2eScript(scaffold, 'format:check');
      expect(
        result.exitCode,
        `e2e format:check failed:\n` + result.output.slice(-2000),
      ).toBe(0);
    },
    8 * 60_000,
  );

  it.skipIf(gate.skip)('format:check — fails on a mis-indented file [Phase 3]', async () => {
    const result = await withMutatedCopy(
      scaffold.projectDir,
      async (copy) => {
        await mutations.mutateE2eFormat(copy);
        return runCommand('pnpm', ['run', 'format:check'], {
          cwd: path.join(copy, 'e2e'),
          timeout: 6 * 60_000,
        });
      },
      { label: 'e2e-format-neg', excludeNodeModules: false },
    );
    expect(result.exitCode).not.toBe(0);
  }, 10 * 60_000);

  // ── lint:code ──────────────────────────────────────────────────────────
  it.skipIf(gate.skip)(
    'lint:code — passes; files-linted > 0 [Phase 2]',
    async () => {
      const result = await runCommand(
        'pnpm',
        ['exec', 'eslint', '.', '--format', 'json'],
        { cwd: path.join(scaffold.projectDir, 'e2e'), timeout: 6 * 60_000 },
      );
      expect(
        result.exitCode,
        `e2e eslint reported findings on a clean scaffold:\n` +
          result.output.slice(-1500),
      ).toBe(0);
      expect(
        countEslintFiles(result),
        `e2e eslint linted 0 files — no-op (§6.4)`,
      ).toBeGreaterThan(0);
    },
    8 * 60_000,
  );

  it.skipIf(gate.skip)('lint:code — fails on a rule violation [Phase 3]', async () => {
    const result = await withMutatedCopy(
      scaffold.projectDir,
      async (copy) => {
        await mutations.mutateE2eLintCode(copy);
        return runCommand('pnpm', ['run', 'lint:code'], {
          cwd: path.join(copy, 'e2e'),
          timeout: 6 * 60_000,
        });
      },
      { label: 'e2e-lint-neg', excludeNodeModules: false },
    );
    expect(
      result.exitCode,
      `e2e lint:code must FAIL on a no-debugger violation`,
    ).not.toBe(0);
  }, 10 * 60_000);

  // ── test:e2e:smoke — the F7 no-op surface (§6.4) ────────────────────────
  it.skipIf(gate.skip)(
    'test:e2e:smoke — selects ≥1 @smoke-tagged test (F7 regression guard) [Phase 2 no-op]',
    async () => {
      // §6.4 / F7: `test:e2e:smoke` is `playwright test --grep @smoke`. The F7
      // bug was that NO test carried a `@smoke` tag, so the grep matched zero
      // tests and the smoke job silently passed having done nothing.
      // `--list --reporter=json` enumerates the SELECTED specs WITHOUT a live
      // stack — the durable, environment-independent F7 guard.
      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          '--grep',
          '@smoke',
          '--list',
          '--reporter=json',
        ],
        { cwd: path.join(scaffold.projectDir, 'e2e'), timeout: 4 * 60_000 },
      );
      const smokeCount = countPlaywrightTests(result);
      expect(
        smokeCount,
        `\`test:e2e:smoke\` selected 0 @smoke-tagged tests — the F7 no-op ` +
          `bug. A full-stack scaffold's smoke suite must tag ≥1 test ` +
          `\`@smoke\`. playwright --list output:\n` + result.output.slice(-2000),
      ).toBeGreaterThan(0);
    },
    6 * 60_000,
  );

  // (live smoke run + Phase-3 broken-endpoint negative live in a separate
  // describe block below — they need Docker and bring up the full stack.)
});

// ── test:e2e:smoke — live full-stack run (Docker) [Phase 2 + Phase 3] ────────
//
// Brings up the canonical compose stack via the acceptance overlay (vendors
// the host `link:` deps into the build context — see harness/live-stack.ts)
// and runs the smoke suite against it. The Phase-2 positive asserts the smoke
// run exits 0 AND executed ≥1 test; the Phase-3 negative breaks the worker's
// `/health` route in-place, rebuilds just that service, and asserts the smoke
// run now FAILS — the §6.4 non-vacuous proof that the smoke suite actually
// probes the live stack.
describe('T3 — e2e live smoke run (full-stack, Docker) [T3]', () => {
  const dockerGate = requireCapabilities('docker');
  const skip = gate.skip || dockerGate.skip;
  const skipReason = gate.skip ? gate.reason : dockerGate.reason;
  let scaffold: GeneratedScaffold;
  let liveProject: string | undefined;

  beforeAll(async () => {
    if (skip) return;
    scaffold = await generateViaCreate(getScenario('full-stack'), {
      generateLockfile: true,
    });
    // Pre-compute the project name so afterAll can tear down a PARTIALLY-up
    // stack even if `startLiveStack` throws (e.g. one service crashed mid-up
    // and the others are still running, holding host ports).
    liveProject = liveStackProjectName(scaffold.projectDir);
    await install(scaffold);
    await prepareLiveStack(scaffold.projectDir);
    await startLiveStack(scaffold.projectDir, { timeoutMs: 10 * 60_000 });
  }, 25 * 60_000);

  afterAll(async () => {
    if (liveProject) {
      // stopLiveStack uses `-p NAME` only (no `-f`), so cleanup still works
      // after we delete the scaffold dir below.
      await stopLiveStack(scaffold?.projectDir ?? process.cwd(), liveProject);
    }
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(skip)(
    `test:e2e:smoke — live run probes the stack [Phase 2] (${skipReason ?? ''})`,
    async () => {
      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          '--grep',
          '@smoke',
          '--reporter=json',
        ],
        {
          cwd: path.join(scaffold.projectDir, 'e2e'),
          timeout: 10 * 60_000,
        },
      );
      expect(
        result.exitCode,
        'live smoke run failed:\n' + result.output.slice(-3000),
      ).toBe(0);
      expect(
        countPlaywrightTests(result),
        'live smoke run executed 0 @smoke tests. Tail of playwright ' +
          'output:\n' + result.output.slice(-3000),
      ).toBeGreaterThan(0);
    },
    14 * 60_000,
  );

  it.skipIf(skip)(
    'test:e2e:smoke — fails when the worker /health route is broken [Phase 3]',
    async () => {
      // Mutate the worker's /health route IN PLACE on the running stack: the
      // smoke run hits the LIVE compose stack, so we mutate + restart the
      // worker service in-place rather than rebuilding from scratch.
      await mutations.mutateWorkerHealthBroken(scaffold.projectDir, 'api');
      // Rebuild + restart only the worker service. Full-stack scenario emits
      // `worker:api`, so the compose service key is `worker-api` (§8 convention).
      const rebuild = await runCommand(
        'docker',
        [
          'compose',
          '-p',
          liveProject!,
          '-f',
          'compose.yaml',
          '-f',
          'compose.acceptance.yaml',
          'up',
          '-d',
          '--build',
          '--wait',
          'worker-api',
        ],
        {
          cwd: scaffold.projectDir,
          timeout: 8 * 60_000,
        },
      );
      expect(
        rebuild.exitCode,
        'worker-api rebuild failed:\n' + rebuild.output.slice(-2000),
      ).toBe(0);

      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          '--grep',
          '@smoke',
          '--reporter=json',
        ],
        {
          cwd: path.join(scaffold.projectDir, 'e2e'),
          timeout: 10 * 60_000,
        },
      );
      expect(
        result.exitCode,
        'live smoke run must FAIL when the worker /health endpoint is ' +
          'broken:\n' + result.output.slice(-3000),
      ).not.toBe(0);
    },
    18 * 60_000,
  );
});
