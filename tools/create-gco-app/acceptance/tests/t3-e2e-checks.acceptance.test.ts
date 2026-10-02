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
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS,
  acceptanceLiveStackTimeoutMs,
  cleanupDir,
  copyScaffold,
  countEslintFiles,
  countPlaywrightTests,
  loadSharedScaffolds,
  liveStackProjectName,
  mutations,
  playwrightFailures,
  playwrightTestFailed,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  runCommand,
  startLiveStack,
  stopLiveStack,
  Tier,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
  type StartedLiveStack,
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

/**
 * Wait until the restarted Worker accepts an HTTP request, regardless of the
 * response status. The Phase-3 mutation deliberately turns `/health` into a
 * 404, so Compose health waiting would reject the very state this test needs.
 */
async function waitForBrokenWorkerToStart(
  projectDir: string,
  projectName: string,
): Promise<void> {
  let lastOutput = '';
  for (let attempt = 0; attempt < 40; attempt++) {
    const probe = await runCommand(
      'docker',
      [
        'compose',
        '-p',
        projectName,
        '-f',
        'compose.yaml',
        '-f',
        'compose.acceptance.yaml',
        'exec',
        '-T',
        'worker-api',
        'node',
        '-e',
        "fetch('http://127.0.0.1:8787/edge/api/health').then(() => process.exit(0)).catch(() => process.exit(1))",
      ],
      { cwd: projectDir, timeout: 10_000 },
    );
    if (probe.exitCode === 0) return;
    lastOutput = probe.output;
    await delay(2_000);
  }
  throw new Error(
    'worker-api did not begin serving HTTP after its negative rebuild:\n' +
      lastOutput.slice(-2000),
  );
}

/**
 * The failure message of a live smoke run: every unexpected Playwright test by
 * title, project and first error line, then the stream that carries the
 * diagnosis. Under `--reporter=json` stdout is one long report line, so its
 * tail names nothing (update-acceptance-suite.md, "Don't tail the combined
 * stream"); stderr gets the tail instead. When no unexpected test is named, the
 * report is missing or says nothing, so stdout's head and tail go in too.
 */
function smokeFailureMessage(heading: string, result: CommandResult): string {
  const failures = playwrightFailures(result);
  const named =
    failures.length > 0
      ? failures.map((f) => `  - ${f.title} [${f.project}]: ${f.error}`).join('\n')
      : '  (no unexpected test named by a Playwright report)';
  const stderr = result.stderr.trim() === '' ? '(empty)' : result.stderr.slice(-3000);
  const stdout =
    failures.length > 0
      ? ''
      : `\nstdout (head):\n${result.stdout.slice(0, 1500)}\nstdout (tail):\n${result.stdout.slice(-1500)}`;
  return `${heading}\nunexpected Playwright tests:\n${named}\nstderr (tail):\n${stderr}${stdout}`;
}

describe('T3 — e2e package checks (full-multi-stack) [T3]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    // full-multi-stack — the smoke test probes the superset scaffold's
    // frontend + worker + go health endpoints.
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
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
describe('T3 — e2e live smoke run (full-multi-stack, Docker) [T3]', () => {
  const dockerGate = requireCapabilities('docker');
  const skip = gate.skip || dockerGate.skip;
  const skipReason = gate.skip ? gate.reason : dockerGate.reason;
  // This describe MUTATES the worker /health route in place (Phase 3) and
  // writes a docker-compose override (prepareLiveStack), so it cannot use the
  // shared scaffold directly — copy it to a throwaway dir and operate on the
  // copy. The copy inherits node_modules so we skip a re-install.
  let scaffold: GeneratedScaffold;
  let workspaceCopy: string;
  let liveProject: string | undefined;
  let started: StartedLiveStack | undefined;
  const liveStackTimeoutMs = acceptanceLiveStackTimeoutMs();

  beforeAll(async () => {
    if (skip) return;
    const shared = await loadSharedScaffolds();
    workspaceCopy = await copyScaffold(shared.fullMultiStack.projectDir, {
      label: 'e2e-live-stack',
      excludeNodeModules: false,
    });
    // Reuse the shared scaffold's Scenario metadata; only projectDir differs.
    scaffold = {
      ...shared.fullMultiStack,
      projectDir: workspaceCopy,
      scenarioDir: path.dirname(workspaceCopy),
    };
    // Pre-compute the project name so afterAll can tear down a PARTIALLY-up
    // stack even if `startLiveStack` throws.
    liveProject = liveStackProjectName(scaffold.projectDir);
    await prepareLiveStack(scaffold.projectDir);
    started = await startLiveStack(scaffold.projectDir, { timeoutMs: liveStackTimeoutMs });
    // What the routed-health poll absorbed: a `404` here is a request the
    // smoke run would otherwise have sent before Traefik routed the service.
    console.log(`[live-stack] routes ready: ${JSON.stringify(started.routes)}`);
  }, liveStackTimeoutMs + ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS);

  afterAll(async () => {
    if (liveProject) {
      // stopLiveStack uses `-p NAME` only (no `-f`), so cleanup still works
      // after we delete the workspace copy below.
      await stopLiveStack(scaffold?.projectDir ?? process.cwd(), liveProject);
    }
    if (workspaceCopy) await cleanupDir(path.dirname(workspaceCopy));
  });

  it.skipIf(skip)(
    `test:e2e:smoke — live run probes the stack [Phase 2] (${skipReason ?? ''})`,
    async () => {
      // The poll is what keeps the first probe out of Traefik's unrouted
      // window, so pin what it waited on: the full-multi-stack shape's two go
      // services and two workers. A partial set passes `startLiveStack`, whose
      // own guard only refuses an empty one.
      expect(started?.routes.map((route) => route.path)).toEqual([
        '/api/server/health',
        '/api/worker/health',
        '/edge/api/health',
        '/edge/edge/health',
      ]);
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
      expect(result.exitCode, smokeFailureMessage('live smoke run failed:', result)).toBe(0);
      expect(
        countPlaywrightTests(result),
        smokeFailureMessage('live smoke run executed 0 @smoke tests.', result),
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
      // The intentionally broken route makes worker-api's healthcheck fail,
      // so `docker compose up --wait` cannot be used for this negative. Wait
      // only for an HTTP response (including the expected 404) before running
      // Playwright; the reporter assertion below proves the named route probe,
      // not a startup race, is what failed.
      await waitForBrokenWorkerToStart(scaffold.projectDir, liveProject!);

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
        smokeFailureMessage(
          'live smoke run must FAIL when the worker /health endpoint is broken:',
          result,
        ),
      ).not.toBe(0);
      expect(
        playwrightTestFailed(result, 'worker health endpoint responds @smoke'),
        smokeFailureMessage(
          'the worker health smoke test must be the failing Playwright spec:',
          result,
        ),
      ).toBe(true);
    },
    18 * 60_000,
  );
});
