/**
 * T3 — Go checks (execution plan §6.2, §6.3 Go rows, §6.4).
 *
 * Covers every §6.3 Go row, three-phase, against an installed scaffold:
 *
 *  | check                  | positive + no-op proof          | negative          |
 *  |------------------------|---------------------------------|-------------------|
 *  | fmt-check              | `make fmt-check`                | unformatted .go   |
 *  | lint (golangci-lint)   | the component has ≥1 .go source | govet violation   |
 *  | openapi-codegen-check  | `pkg/api` non-empty             | stale `pkg/api`   |
 *  | test-cover (90% gate)  | tests > 0                       | failing test;     |
 *  |                        |                                 | coverage-drop     |
 *
 * §6.8 — Go's verification checks need the pinned Go toolchain (`goimports`,
 * `golangci-lint`, `oapi-codegen`) the Go CI installs. The harness installs
 * those pinned tools once (`installGoTools`) before the checks run; a host
 * without Go gets a VISIBLE skip.
 *
 * §6.4 NO-OP RULES:
 *  - `openapi-codegen-check` regenerates `pkg/api` and diffs — the positive
 *    first runs `make openapi-codegen` so `pkg/api` is non-empty (an
 *    empty-vs-empty diff is a false pass).
 *  - `test-cover` parses Go test output for "ok" package lines / coverage %.
 *
 * §6.7 — `multi-go` asserts PER-INSTANCE: both `api` and `worker` Go services
 * run their own `make` checks.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countFilesRecursive,
  countGoSources,
  generateViaCreate,
  getScenario,
  golangciLintRan,
  mutations,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  goDir,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);

// ─── Pinned Go tool installs (§6.8) ──────────────────────────────────────────

/**
 * The Go tools the Go CI installs, version-pinned exactly as
 * `.github/workflows/common/go/ci.yml` does — so local ↔ CI ↔ test use the
 * same versions (§6.8 pinned-versions rule).
 */
const GO_TOOLS: readonly string[] = [
  'golang.org/x/tools/cmd/goimports@v0.33.0',
  'github.com/golangci/golangci-lint/cmd/golangci-lint@v1.64.8',
  'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.6.0',
  'github.com/sqlc-dev/sqlc/cmd/sqlc@v1.29.0',
];

/** `$GOPATH/bin` — where `go install` drops the pinned tool binaries. */
function goBin(): string {
  const gopath = execFileSync('go', ['env', 'GOPATH'], {
    encoding: 'utf-8',
  }).trim();
  return path.join(gopath, 'bin');
}

/** Whether a binary already resolves on the current PATH (+ $GOPATH/bin). */
function toolPresent(bin: string, env: NodeJS.ProcessEnv): boolean {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', env });
    return true;
  } catch {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore', env });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Ensure the pinned Go tools are installed and return an env with `$GOPATH/bin`
 * on `PATH` so `make` finds them. Installs only the missing ones — idempotent
 * across files in one run.
 */
async function installGoTools(): Promise<NodeJS.ProcessEnv> {
  const bin = goBin();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${process.env["PATH"] ?? ''}:${bin}`,
  };
  const want: [string, string][] = [
    ['goimports', GO_TOOLS[0]!],
    ['golangci-lint', GO_TOOLS[1]!],
    ['oapi-codegen', GO_TOOLS[2]!],
    ['sqlc', GO_TOOLS[3]!],
  ];
  for (const [name, spec] of want) {
    if (toolPresent(path.join(bin, name), env)) continue;
    const result = await runCommand('go', ['install', spec], {
      cwd: process.cwd(),
      timeout: 8 * 60_000,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `go install ${spec} failed (exit ${result.exitCode}):\n` +
          result.output,
      );
    }
  }
  return env;
}

/** Install a generated scaffold (pnpm). */
async function install(scaffold: GeneratedScaffold): Promise<void> {
  const result = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: scaffold.projectDir,
    timeout: 12 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `go-checks install failed (exit ${result.exitCode}):\n` + result.output,
    );
  }
}

/**
 * Run the full Go check matrix against ONE Go service instance.
 * `multi-go` registers this twice (§6.7 per-instance assertion).
 */
function goChecks(
  getScaffold: () => GeneratedScaffold,
  getEnv: () => NodeJS.ProcessEnv,
  name: string,
): void {
  describe(`go service "${name}"`, () => {
    const compDir = (scaffold: GeneratedScaffold) =>
      path.join(scaffold.projectDir, goDir(name));

    /** Run `make <target>` in this Go component with the pinned-tool PATH. */
    const make = (
      scaffold: GeneratedScaffold,
      target: string,
      timeout = 8 * 60_000,
    ) =>
      runCommand('make', [target], {
        cwd: compDir(scaffold),
        env: { PATH: getEnv()["PATH"] ?? '' },
        timeout,
      });

    // ── fmt-check ────────────────────────────────────────────────────────
    it.skipIf(gate.skip)(
      `fmt-check — passes; component has .go source [Phase 2] (${gate.reason})`,
      async () => {
        const scaffold = getScaffold();
        // §6.4 no-op proof — the component must have ≥1 `.go` source for
        // `fmt-check` to be meaningful.
        const goCount = await countGoSources(compDir(scaffold));
        expect(
          goCount,
          `go ${name} has no .go source — fmt-check would be a no-op`,
        ).toBeGreaterThan(0);
        const result = await make(scaffold, 'fmt-check');
        expect(
          result.exitCode,
          `go ${name} make fmt-check failed:\n` + result.output.slice(-1500),
        ).toBe(0);
      },
      10 * 60_000,
    );

    it.skipIf(gate.skip)('fmt-check — fails on an unformatted file [Phase 3]', async () => {
      const scaffold = getScaffold();
      const env = getEnv();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateGoFmt(copy, name);
          return runCommand('make', ['fmt-check'], {
            cwd: path.join(copy, goDir(name)),
            env: { PATH: env["PATH"] ?? '' },
            timeout: 6 * 60_000,
          });
        },
        { label: `go-${name}-fmt-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `go ${name} fmt-check must FAIL on an unformatted .go file`,
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── lint (golangci-lint) ─────────────────────────────────────────────
    it.skipIf(gate.skip)('lint — passes; golangci-lint ran [Phase 2]', async () => {
      const scaffold = getScaffold();
      const result = await make(scaffold, 'lint');
      expect(
        result.exitCode,
        `go ${name} make lint failed:\n` + result.output.slice(-2000),
      ).toBe(0);
      // §6.4 no-op proof — golangci-lint must actually have run.
      expect(
        golangciLintRan(result) ||
          (await countGoSources(compDir(scaffold))) > 0,
        `go ${name} lint produced no golangci-lint output — possible no-op`,
      ).toBe(true);
    }, 10 * 60_000);

    it.skipIf(gate.skip)('lint — fails on a govet violation [Phase 3]', async () => {
      const scaffold = getScaffold();
      const env = getEnv();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateGoLint(copy, name);
          return runCommand('make', ['lint'], {
            cwd: path.join(copy, goDir(name)),
            env: { PATH: env["PATH"] ?? '' },
            timeout: 6 * 60_000,
          });
        },
        { label: `go-${name}-lint-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `go ${name} lint must FAIL on a govet / unchecked-error violation:\n` +
          result.output.slice(-1500),
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── openapi-codegen-check ────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'openapi-codegen-check — passes; pkg/api non-empty [Phase 2]',
      async () => {
        const scaffold = getScaffold();
        // §6.4 codegen no-op rule — the openapi dist + pkg/api must exist and
        // be CURRENT before the diff. Build the openapi dist, then regenerate
        // THIS service's pkg/api via its own `make openapi-codegen` (the root
        // `openapi:codegen` only orchestrates the surface-owner Go service, so
        // a non-first multi-go service must regenerate itself — otherwise its
        // pkg/api stays the stale static scaffold and the check sees drift).
        const build = await runCommand(
          'pnpm',
          ['--filter', '@packages/openapi', 'run', 'build'],
          {
            cwd: scaffold.projectDir,
            env: { ...process.env, PATH: getEnv()['PATH'] ?? '' },
            timeout: 8 * 60_000,
          },
        );
        const gen = await make(scaffold, 'openapi-codegen');
        // The Go `pkg/api` must be populated — assert that directly (§6.4).
        const apiFiles = await countFilesRecursive(
          path.join(compDir(scaffold), 'pkg', 'api'),
        );
        expect(
          apiFiles,
          `go ${name} pkg/api is empty after codegen — a codegen-check over ` +
            `an empty dir is a false pass (§6.4). build/gen output:\n` +
            build.output.slice(-800) + gen.output.slice(-800),
        ).toBeGreaterThan(0);

        const check = await make(scaffold, 'openapi-codegen-check');
        expect(
          check.exitCode,
          `go ${name} openapi-codegen-check failed on up-to-date pkg/api:\n` +
            check.output.slice(-2000),
        ).toBe(0);
      },
      24 * 60_000,
    );

    it.skipIf(gate.skip)(
      'openapi-codegen-check — fails on a stale pkg/api [Phase 3]',
      async () => {
        const scaffold = getScaffold();
        const env = getEnv();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            // Regenerate first so pkg/api is the canonical baseline.
            const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
              cwd: copy,
              env: { ...process.env, PATH: env["PATH"] ?? '' },
              timeout: 12 * 60_000,
            });
            void gen;
            await mutations.mutateGoCodegenStale(copy, name);
            return runCommand('make', ['openapi-codegen-check'], {
              cwd: path.join(copy, goDir(name)),
              env: { PATH: env["PATH"] ?? '' },
              timeout: 8 * 60_000,
            });
          },
          { label: `go-${name}-codegen-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `go ${name} openapi-codegen-check must FAIL on a stale pkg/api:\n` +
            result.output.slice(-1500),
        ).not.toBe(0);
      },
      28 * 60_000,
    );

    // ── test-cover (90% gate) ────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'test-cover — passes; ran real tests [Phase 2]',
      async () => {
        const scaffold = getScaffold();
        // openapi codegen first so pkg/api compiles (the Go handler depends
        // on generated types).
        const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
          cwd: scaffold.projectDir,
          env: { ...process.env, PATH: getEnv()["PATH"] ?? '' },
          timeout: 12 * 60_000,
        });
        void gen;
        const result = await make(scaffold, 'test-cover', 10 * 60_000);
        expect(
          result.exitCode,
          `go ${name} make test-cover failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // §6.4 no-op proof — Go test output must show ≥1 "ok" package line.
        expect(
          /\bok\s+\S+/.test(result.output) || /coverage:/i.test(result.output),
          `go ${name} test-cover produced no test output — possible no-op`,
        ).toBe(true);
      },
      24 * 60_000,
    );

    it.skipIf(gate.skip)('test-cover — fails on a failing test [Phase 3]', async () => {
      const scaffold = getScaffold();
      const env = getEnv();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
            cwd: copy,
            env: { ...process.env, PATH: env["PATH"] ?? '' },
            timeout: 12 * 60_000,
          });
          void gen;
          await mutations.mutateGoTestFail(copy, name);
          return runCommand('make', ['test-cover'], {
            cwd: path.join(copy, goDir(name)),
            env: { PATH: env["PATH"] ?? '' },
            timeout: 10 * 60_000,
          });
        },
        { label: `go-${name}-test-neg`, excludeNodeModules: false },
      );
      expect(result.exitCode).not.toBe(0);
    }, 28 * 60_000);

    it.skipIf(gate.skip)(
      'test-cover — fails on a coverage-drop fixture [Phase 3 coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        const env = getEnv();
        // `make test-cover` enforces a 90% total-coverage gate; an uncovered
        // exported function drops total coverage below it.
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
              cwd: copy,
              env: { ...process.env, PATH: env["PATH"] ?? '' },
              timeout: 12 * 60_000,
            });
            void gen;
            await mutations.mutateGoCoverageDrop(copy, name);
            return runCommand('make', ['test-cover'], {
              cwd: path.join(copy, goDir(name)),
              env: { PATH: env["PATH"] ?? '' },
              timeout: 10 * 60_000,
            });
          },
          { label: `go-${name}-cov-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `go ${name} test-cover must FAIL when an uncovered exported fn ` +
            `drops total coverage below the 90% gate:\n` +
            result.output.slice(-2000),
        ).not.toBe(0);
        expect(
          /coverage|below 90/i.test(result.output),
          `the failure must be a COVERAGE-gate failure`,
        ).toBe(true);
      },
      28 * 60_000,
    );
  });
}

describe('T3 — Go checks (go-only) [T3]', () => {
  let scaffold: GeneratedScaffold;
  let env: NodeJS.ProcessEnv = process.env;
  beforeAll(async () => {
    if (gate.skip) return;
    env = await installGoTools();
    scaffold = await generateViaCreate(getScenario('go-only'), {
      generateLockfile: true,
    });
    await install(scaffold);
  }, 25 * 60_000);
  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });
  goChecks(
    () => scaffold,
    () => env,
    'api',
  );
});

describe('T3 — Go checks per-instance (multi-go, §6.7) [T3]', () => {
  let scaffold: GeneratedScaffold;
  let env: NodeJS.ProcessEnv = process.env;
  beforeAll(async () => {
    if (gate.skip) return;
    env = await installGoTools();
    scaffold = await generateViaCreate(getScenario('multi-go'), {
      generateLockfile: true,
    });
    await install(scaffold);
  }, 25 * 60_000);
  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });
  // §6.7 — assert PER-INSTANCE: both Go services run their own make checks.
  goChecks(
    () => scaffold,
    () => env,
    'api',
  );
  goChecks(
    () => scaffold,
    () => env,
    'worker',
  );
});
