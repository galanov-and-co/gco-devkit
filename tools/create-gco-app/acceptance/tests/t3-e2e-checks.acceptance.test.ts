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

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countEslintFiles,
  countPlaywrightTests,
  generateViaCreate,
  getScenario,
  mutations,
  requireTier,
  runCommand,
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

  // ── test:e2e (live smoke run) — Docker; DEFERRED under useLocalDeps ──────
  //
  // The live smoke run needs `stack:up` → `docker compose build`, which builds
  // each service's image. The acceptance harness links the current devkit
  // checkout via `useLocalDeps` (§6.1 — "test THIS code"), which rewrites the
  // scaffold's `@galanov-and-co/*` deps to `link:` paths POINTING AT THE HOST
  // checkout. A Docker build runs in an isolated context and CANNOT resolve a
  // host-absolute `link:` path, so `pnpm install --frozen-lockfile` inside the
  // d1-migrate / worker / go image build fails.
  //
  // This is an inherent tension between §6.1 (link local deps) and a real
  // `docker compose build`. The live smoke run + its Phase-3 broken-endpoint
  // negative are therefore DEFERRED to the nightly job, which must run them
  // against a NON-linked scaffold (published `@galanov-and-co/*` packages) or
  // a DinD setup that bind-mounts the devkit into the build context.
  //
  // The durable, environment-independent F7 guarantee — that `test:e2e:smoke`
  // selects ≥1 `@smoke`-tagged test — is fully covered by the `--list` test
  // above; it needs no live stack and runs on every invocation.
  it.skipIf(gate.skip)(
    'test:e2e — live smoke run DEFERRED to nightly (useLocalDeps blocks docker build)',
    () => {
      // Confirm the deferral reason holds: the scaffold IS useLocalDeps-linked
      // (so a `docker compose build` cannot resolve its host `link:` deps).
      // This keeps the deferral HONEST — if a future harness change stops
      // linking, this assertion flips and the live run must be wired up.
      // Evaluated HERE (not at describe-eval) — `scaffold` is set in beforeAll.
      expect(
        isLocalDepsLinked(() => scaffold),
        `the e2e scaffold is NOT useLocalDeps-linked — the live smoke run ` +
          `is now feasible and must be implemented (not left deferred).`,
      ).toBe(true);
      console.warn(
        `[T3 DEFERRED] e2e \`test:e2e\` live smoke run + its Phase-3 ` +
          `broken-endpoint negative are deferred to the nightly job: a ` +
          `useLocalDeps-linked scaffold's host \`link:\` deps are ` +
          `unresolvable inside a \`docker compose build\`. The F7 ` +
          `@smoke-selection guard (above) covers the core regression.`,
      );
    },
  );
});

/**
 * True when a generated scaffold has `useLocalDeps` `link:` overrides — i.e.
 * its `@galanov-and-co/*` deps point at the host devkit checkout and a Docker
 * build cannot resolve them. Read from `pnpm-workspace.yaml` `overrides:`.
 */
function isLocalDepsLinked(getScaffold: () => GeneratedScaffold): boolean {
  try {
    const ws = readFileSync(
      path.join(getScaffold().projectDir, 'pnpm-workspace.yaml'),
      'utf-8',
    );
    return ws.includes('link:');
  } catch {
    return false;
  }
}
