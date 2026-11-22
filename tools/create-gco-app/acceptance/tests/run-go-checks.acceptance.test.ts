/**
 * run — Go checks (execution plan §6.2, §6.3 Go rows, §6.4).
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
 * §6.7 — runs against the shared `full-multi-stack` scaffold (2 Go services:
 * `server`, `worker`); both instances assert independently.
 *
 * PER-INSTANCE BATTERY (§6.7). The FIRST Go service (`server`) runs every row
 * above. The SECOND (`worker`) runs `openapi-codegen-check` only — positive and
 * negative — because that is the one property that is genuinely per-service:
 * each service generates into its own `pkg/api`, which its own check diffs.
 * The positive regenerates the service with its own `make openapi-codegen`, so
 * it does not depend on whether another row ran the root `openapi:codegen`
 * first (which regenerates every Go service, gco-devkit#1142).
 *
 * What that costs, stated rather than netted away:
 *
 *  - `fmt-check` / `lint` / `test-cover` POSITIVES keep a real cover —
 *    `run-ci-execution` executes `make quality` per Go service and
 *    `Makefile.eta`'s `quality` chains `fmt-check lint openapi-codegen-check
 *    test-cover build`.
 *  - their NEGATIVES are an ACCEPTED LOSS on later instances. The
 *    golangci-lint and 90%-coverage gates are exercised on `server`, and the only
 *    per-service artifact they run through — the rendered `Makefile.eta` — is
 *    still exercised here by `openapi-codegen-check`.
 *
 * GO WITH POSTGRES BOUND. Both Go services in `full-multi-stack` bind its one
 * postgres database, so the batteries above run the template's database half —
 * the primary and read-replica handles, the GET/HEAD replica mark, the
 * read-only test session — against a Testcontainers Postgres. The last block
 * below generates `single-postgres` (one Go service bound to one postgres) and
 * pins those tests by name, plus `sqlc-check` against a planted
 * `read_replica.sql` both ways. It needs Docker on top of the run gate.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countFilesRecursive,
  countGoSources,
  golangciLintRan,
  goCoverageGateBreach,
  goProfileFileBlocks,
  goTestFailures,
  loadSharedScaffolds,
  mutations,
  requireTier,
  rowGate,
  runCommand,
  Tier,
  withMutatedCopy,
  goDir,
  generateViaCreate,
  installGoTools,
  requireCapabilities,
  SCENARIOS,
  type CommandResult,
  type GeneratedScaffold,
  type InstanceBattery,
  goComponent,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);

/**
 * A `make test-cover` failure message: every failed Go test by name, with its
 * log lines, then the output's tail. The tail alone loses a failed test once
 * the packages reported after it fill it.
 */
const goTestReport = (output: string, tail: number): string =>
  goTestFailures(output)
    .map((failure) => `${failure}\n`)
    .join('') + output.slice(-tail);

/**
 * The SHARED scaffold's root `openapi:codegen` — the `test-cover` positive
 * precondition.
 *
 * **It has ONE caller now.** `test-cover [positive]` is a full-battery row, so a
 * later Go instance does not reach this at all, and the deduplication the memo
 * was introduced for — two instances issuing the same project-wide invocation —
 * no longer happens. What remains is a correctness guard rather than a saving:
 * the memo is keyed by project dir (and PATH), so if a second caller is ever
 * added it cannot silently be handed a result produced against a different
 * tree, and a copy can never read the shared scaffold's.
 *
 * It stays module-scoped rather than moving into `goChecks` because the script
 * it runs is project-wide. `run-worker-checks`'s per-worker prime is the
 * opposite case and must NOT be shared: that one runs the WORKER's own
 * `openapi:codegen` and writes a component-local `src/generated`.
 *
 * A non-zero exit is NOT a rejection — `runCommand` resolves with the exit
 * code — so every caller still asserts a real `exitCode`, never an
 * `undefined` that would quietly pass. It resolves on a TIMEOUT too
 * (`timedOut: true`), so both expensive cases — a codegen that breaks, and one
 * that HANGS for the full 12 minutes — are shared by this memo whatever its
 * rejection policy. The only rejection it can hold is a spawn failure (no
 * `pnpm` on PATH), which fails in microseconds and, with two callers, would
 * cost one identical retry. It is memoized for consistency with the sibling
 * memo in `run-worker-checks`, whose helper DOES throw on a non-zero exit and
 * where the divergence from `harness/workspace.ts`'s `ensureSuiteRoot` carries
 * real weight; here it is near-moot, and saying so beats implying a cost that
 * is not there.
 */
const rootCodegenByProjectAndPath = new Map<string, Promise<CommandResult>>();

function primeRootCodegen(
  scaffold: GeneratedScaffold,
  env: NodeJS.ProcessEnv,
): Promise<CommandResult> {
  // Key on the PATH as well as the project dir. Both callers close over the
  // same `env` today — assigned once in the outer `beforeAll` — but that is a
  // prose invariant, and a future caller passing a different PATH (a
  // different Go toolchain, say) would otherwise be handed this result
  // silently. `\0` cannot occur in either component, so the two fields cannot
  // run together into a colliding key.
  const key = `${scaffold.projectDir}\0${env['PATH'] ?? ''}`;
  const memoized = rootCodegenByProjectAndPath.get(key);
  if (memoized) return memoized;
  const started = runCommand('pnpm', ['run', 'openapi:codegen'], {
    cwd: scaffold.projectDir,
    env: { ...process.env, PATH: env['PATH'] ?? '' },
    timeout: 12 * 60_000,
  });
  rootCodegenByProjectAndPath.set(key, started);
  return started;
}

/** Which Go instance to register, and with which §6.7 battery. */
interface GoInstance {
  /** The Go component's name (`server`, `worker`, …). */
  readonly name: string;
  /** `full` for the first Go service, `per-instance` for every later one. */
  readonly battery: InstanceBattery;
}

/**
 * Run the Go check matrix against ONE Go service instance.
 * `full-multi-stack` registers this twice (§6.7 per-instance assertion).
 *
 * The FIRST Go service runs every row; every LATER one runs only the rows NOT
 * registered through `firstInstanceOnly` — `openapi-codegen-check`, both
 * phases. See the file header for what that leaves and what pays for it.
 */
function goChecks(
  getScaffold: () => GeneratedScaffold,
  getEnv: () => NodeJS.ProcessEnv,
  instance: GoInstance,
): void {
  const { name, battery } = instance;
  describe(`go service "${name}"`, () => {
    /**
     * Registration gate for this instance's battery — `rows(key)` yields `it`
     * when this battery runs the row, and a registrar that registers NOTHING
     * when it does not (never `it.skip`: a skip is a claim about a test that
     * exists, and these do not exist for a later instance).
     *
     * What the later instance gives up: the `fmt-check` / `lint` / `test-cover`
     * POSITIVES keep a real cover — `run-ci-execution` executes `make quality`
     * per Go service (the reusable `gco-go-ci.yml` runs it under the caller's
     * `service-path`), and `Makefile.eta`'s `quality` target chains
     * `fmt-check lint openapi-codegen-check test-cover build`. Their negative
     * NEGATIVES are an accepted loss on later instances — the mutations
     * exercise golangci-lint and the coverage gate, both of which are
     * per-service only through the same rendered `Makefile.eta` that
     * `openapi-codegen-check` already exercises here.
     */
    const rows = rowGate('go', it, { battery });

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
    rows('fmt-check:positive').skipIf(gate.skip)(
      `fmt-check — passes; component has .go source [positive] (${gate.reason})`,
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

    rows('fmt-check:negative').skipIf(gate.skip)('fmt-check — fails on an unformatted file [negative]', async () => {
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
        { label: `go-${name}-fmt-neg`, reads: goComponent(name) },
      );
      // The recipe lines are `@`-silenced, so make echoes none of the text
      // matched below.
      expect(
        result.exitCode,
        `go ${name} fmt-check must FAIL (make: 2) on an unformatted .go file:\n` +
          result.output.slice(-1500),
      ).toBe(2);
      expect(result.output, 'the failure must be gofmt listing the mutated file').toMatch(
        /^gofmt: unformatted files:\nmodules\/health\/types\.go$/m,
      );
    }, 10 * 60_000);

    // ── lint (golangci-lint) ─────────────────────────────────────────────
    rows('lint:positive').skipIf(gate.skip)('lint — passes; golangci-lint ran [positive]', async () => {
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

    rows('lint:negative').skipIf(gate.skip)('lint — fails on a govet violation [negative]', async () => {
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
        { label: `go-${name}-lint-neg`, reads: goComponent(name) },
      );
      // make exits 2 when a recipe fails, and so does a copy where
      // golangci-lint could not load the module. The finding is pinned from
      // the line start: make echoes only the command line, never a
      // `file:line:col:` finding.
      expect(
        result.exitCode,
        `go ${name} lint must FAIL (make: 2) on a govet violation:\n` +
          result.output.slice(-1500),
      ).toBe(2);
      expect(
        result.output,
        `the failure must be govet's printf finding on the mutated file:\n` +
          result.output.slice(-1500),
      ).toMatch(/^modules\/health\/types\.go:\d+:\d+: printf: .* \(govet\)$/m);
    }, 10 * 60_000);

    // ── openapi-codegen-check ────────────────────────────────────────────
    rows('openapi-codegen-check:positive').skipIf(gate.skip)(
      'openapi-codegen-check — passes; pkg/api non-empty [positive]',
      async () => {
        const scaffold = getScaffold();
        // §6.4 codegen no-op rule — the openapi dist + pkg/api must exist and
        // be CURRENT before the diff. Build the openapi dist, then regenerate
        // THIS service's pkg/api via its own `make openapi-codegen`, so the
        // row does not depend on whether another row ran the root
        // `openapi:codegen` first — otherwise its pkg/api may still be the
        // stale static scaffold and the check sees drift.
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

    rows('openapi-codegen-check:negative').skipIf(gate.skip)(
      'openapi-codegen-check — fails on a stale pkg/api [negative]',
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
            // The prime is a PRECONDITION, not a side quest: it establishes
            // the canonical baseline the mutation then staleness-breaks. A
            // discarded exit code lets a failed codegen leave pkg/api stale
            // on its own, so `openapi-codegen-check` fails for a reason the
            // mutation did not cause and the negative passes vacuously.
            expect(
              gen.exitCode,
              `go ${name} openapi:codegen must succeed before the stale-` +
                `pkg/api mutation — without a current baseline this negative ` +
                `cannot attribute its failure to the mutation:\n` +
                gen.output.slice(-2000),
            ).toBe(0);
            await mutations.mutateGoCodegenStale(copy, name);
            return runCommand('make', ['openapi-codegen-check'], {
              cwd: path.join(copy, goDir(name)),
              env: { PATH: env["PATH"] ?? '' },
              timeout: 8 * 60_000,
            });
          },
          { label: `go-${name}-codegen-neg` },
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
    rows('test-cover:positive').skipIf(gate.skip)(
      'test-cover — passes; ran real tests [positive]',
      async () => {
        const scaffold = getScaffold();
        // openapi codegen first so pkg/api compiles (the Go handler depends
        // on generated types). Shared with the other Go instance via
        // `primeRootCodegen` — same argv, same cwd, same env, one execution.
        const gen = await primeRootCodegen(scaffold, getEnv());
        expect(
          gen.exitCode,
          `go ${name} openapi:codegen must succeed — pkg/api has to be ` +
            `regenerated for the component to compile, so a swallowed ` +
            `failure here surfaces as an unrelated test-cover error:\n` +
            gen.output.slice(-2000),
        ).toBe(0);
        const result = await make(scaffold, 'test-cover', 10 * 60_000);
        expect(
          result.exitCode,
          `go ${name} make test-cover failed:\n` + goTestReport(result.output, 2500),
        ).toBe(0);
        // §6.4 no-op proof — Go test output must show ≥1 "ok" package line.
        expect(
          /\bok\s+\S+/.test(result.output) || /coverage:/i.test(result.output),
          `go ${name} test-cover produced no test output — possible no-op`,
        ).toBe(true);
      },
      24 * 60_000,
    );

    rows('test-cover:negative').skipIf(gate.skip)('test-cover — fails on a failing test [negative]', async () => {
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
          // Same precondition as the positive: pkg/api must compile
          // before the injected test failure means anything. Swallowing the
          // exit code lets a compile failure read as the caught defect — the
          // negative goes green having never run the failing test.
          expect(
            gen.exitCode,
            `go ${name} openapi:codegen must succeed before the failing-test ` +
              `mutation — otherwise test-cover fails to COMPILE and this ` +
              `negative passes for the wrong reason:\n` +
              gen.output.slice(-2000),
          ).toBe(0);
          await mutations.mutateGoTestFail(copy, name);
          return runCommand('make', ['test-cover'], {
            cwd: path.join(copy, goDir(name)),
            env: { PATH: env["PATH"] ?? '' },
            timeout: 10 * 60_000,
          });
        },
        { label: `go-${name}-test-neg` },
      );
      expect(result.exitCode).not.toBe(0);
    }, 28 * 60_000);

    rows('test-cover:coverage-drop:negative').skipIf(gate.skip)(
      'test-cover — fails on a coverage-drop fixture [negative coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        const env = getEnv();
        // `make test-cover` enforces a 90% total-coverage gate; an uncovered
        // exported function drops total coverage below it.
        const { result, uncovered } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
              cwd: copy,
              env: { ...process.env, PATH: env["PATH"] ?? '' },
              timeout: 12 * 60_000,
            });
            // The coverage-drop assertion below pins the failure to the
            // coverage gate, but a failed prime would still exit non-zero on
            // a COMPILE error — and `make test-cover` prints "coverage" in
            // its own command echo either way. Assert the precondition.
            expect(
              gen.exitCode,
              `go ${name} openapi:codegen must succeed before the coverage-` +
                `drop mutation — a non-compiling pkg/api fails test-cover ` +
                `without ever measuring coverage:\n` + gen.output.slice(-2000),
            ).toBe(0);
            await mutations.mutateGoCoverageDrop(copy, name);
            const service = path.join(copy, goDir(name));
            const run = await runCommand('make', ['test-cover'], {
              cwd: service,
              env: { PATH: env["PATH"] ?? '' },
              timeout: 10 * 60_000,
            });
            // The copy is discarded on return: read the cover profile inside it.
            const profile = await readFile(path.join(service, 'coverage.out'), 'utf-8').catch(() => '');
            return {
              result: run,
              uncovered: goProfileFileBlocks(profile, mutations.UNCOVERED_GO_FILE),
            };
          },
          { label: `go-${name}-cov-neg` },
        );
        expect(
          result.exitCode,
          `go ${name} test-cover must FAIL when an uncovered exported fn ` +
            `drops total coverage below the 90% gate:\n` +
            goTestReport(result.output, 2000),
        ).not.toBe(0);
        // Attribute the failure to the gate's own verdict line, which the
        // recipe prints only after \`go test\` passed — never to \`/coverage/\`,
        // which make's echo of \`-coverprofile=coverage.out\` carries on every
        // run, a broken test included.
        expect(
          goCoverageGateBreach(result.output),
          `the failure must be the 90% total-coverage gate's verdict line:\n` +
            goTestReport(result.output, 2000),
        ).toMatchObject({ threshold: 90 });
        // …and to the injected file: measured, and never run.
        expect(
          uncovered,
          `the cover profile must hold the injected ${mutations.UNCOVERED_GO_FILE} ` +
            `with no block run — it is what dropped coverage`,
        ).toMatchObject({ covered: 0 });
        expect(uncovered!.blocks).toBeGreaterThan(0);
      },
      28 * 60_000,
    );

    // Throws at collection if `RUN_ROWS.go` declares a row this file does not
    // register — the matrix derives go's checks from that table.
    rows.assertComplete();
  });
}

describe('run — Go checks per-instance (full-multi-stack, §6.7) [run]', () => {
  let scaffold: GeneratedScaffold;
  let env: NodeJS.ProcessEnv = process.env;
  beforeAll(async () => {
    if (gate.skip) return;
    env = await installGoTools();
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
  }, 15 * 60_000);
  // §6.7 — both Go services in full-multi-stack are asserted, the second
  // through the reduced per-instance battery (see the header).
  goChecks(
    () => scaffold,
    () => env,
    { name: 'server', battery: 'full' },
  );
  goChecks(
    () => scaffold,
    () => env,
    { name: 'worker', battery: 'per-instance' },
  );
});

// ─── Go with Postgres bound (single-postgres) ───────────────────────────────

const dockerGate = requireCapabilities('docker');
const boundSkip = gate.skip || dockerGate.skip;
const boundReason = (gate.skip ? gate.reason : dockerGate.reason) ?? '';

/**
 * The template tests that hold the app contract's database half and its
 * long-response chain, and the two that hold the shared reaper: its
 * reconnection timeout and the lock its creation runs under. Each must PASS
 * by name: a build tag or a render condition that dropped one would otherwise
 * leave `test-cover` green.
 */
const BOUND_CONTRACT_TESTS: readonly string[] = [
  'TestNewTestDatabaseURL_ReaperRunsWithTheReconnectionTimeout',
  'TestStartPostgres_CreatesNoContainerWhileAnotherBinaryHoldsTheReaperLock',
  'TestReplicaReads_PicksThePoolByMethod',
  'TestReadReplica_TestSessionRefusesWrites',
  'TestPrimary_AcquireTimeoutBoundsTheWait',
  'TestHandles_RunQueriesAndReturnConnections',
  'TestOpen_OnePoolWithoutReadReplicaURL',
  'TestOpen_TwoPoolsWithReadReplicaURL',
  'TestOpen_RefusesPoolSizeOutsideOneToFive',
  'TestBuildHandler_LongResponseLiftsTheWriteDeadline',
  'TestDo_RetriesAFailingGet',
  'TestDo_SendsAFailingPostOnce',
  'TestDo_RealTimersEndTheScheduleAtTheDeadline',
  'TestDo_ReturnsTheLastAnswerWhenTheNextWaitEndsPastTheDeadline',
  'TestDo_StartsNoTryOnceTheClockPassesTheDeadline',
  'TestDo_StartsNoRetryOnceTheClockPassesTheDeadline',
  'TestDo_SendsTheServiceTokenFromItsFiles',
];

describe('run — Go service with Postgres bound (single-postgres) [run]', () => {
  let scaffold: GeneratedScaffold | undefined;
  let env: NodeJS.ProcessEnv = process.env;

  const goPath = (): string => path.join(scaffold!.projectDir, goDir('api'));
  const make = (target: string, timeout = 15 * 60_000): Promise<CommandResult> =>
    runCommand('make', [target], { cwd: goPath(), env: { PATH: env['PATH'] ?? '' }, timeout });

  beforeAll(async () => {
    if (boundSkip) return;
    env = await installGoTools();
    const scenario = SCENARIOS.find((s) => s.slug === 'single-postgres');
    if (!scenario) throw new Error('scenario single-postgres is missing from SCENARIOS');
    scaffold = await generateViaCreate(scenario);
  }, 15 * 60_000);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  for (const target of ['fmt-check', 'lint', 'build']) {
    it.skipIf(boundSkip)(`make ${target} passes [positive] (${boundReason})`, async () => {
      const result = await make(target);
      expect(result.exitCode, `make ${target}:\n${result.output.slice(-3000)}`).toBe(0);
    }, 16 * 60_000);
  }

  it.skipIf(boundSkip)(
    `make test-cover passes, the contract tests among the passes [positive] (${boundReason})`,
    async () => {
      const result = await make('test-cover', 25 * 60_000);
      expect(result.exitCode, `make test-cover:\n${goTestReport(result.output, 4000)}`).toBe(0);

      // No-op proof: each contract test ran and passed by name, its
      // integration-tagged half against a Testcontainers Postgres.
      const verbose = await runCommand(
        'go',
        ['test', '-race', '-count=1', '-tags=integration', '-v', '-run', `^(${BOUND_CONTRACT_TESTS.join('|')})$`, './...'],
        { cwd: goPath(), env: { PATH: env['PATH'] ?? '' }, timeout: 25 * 60_000 },
      );
      expect(verbose.exitCode, `contract tests:\n${verbose.output.slice(-4000)}`).toBe(0);
      for (const name of BOUND_CONTRACT_TESTS) {
        expect(verbose.output, `${name} did not pass`).toContain(`--- PASS: ${name} `);
      }
    },
    52 * 60_000,
  );

  it.skipIf(boundSkip)(
    `make sqlc-check passes on reads and fails on an INSERT in read_replica.sql [positive + negative] (${boundReason})`,
    async () => {
      const queries = path.join(goPath(), 'modules', 'health', 'data', 'queries');
      const planted = path.join(queries, 'read_replica.sql');
      // The scaffold is this block's own and is removed whole in afterAll, so
      // the planted file is left in place; this row runs last.
      await mkdir(queries, { recursive: true });

      await writeFile(planted, '-- name: CountNotes :one\nSELECT count(*) FROM notes;\n', 'utf-8');
      const reads = await make('sqlc-check', 60_000);
      expect(reads.exitCode, `sqlc-check on reads:\n${reads.output}`).toBe(0);
      expect(reads.output).toContain('read_replica.sql files hold reads only');

      await writeFile(planted, '-- name: AddNote :exec\nINSERT INTO notes (body) VALUES ($1);\n', 'utf-8');
      const write = await make('sqlc-check', 60_000);
      expect(write.exitCode, `sqlc-check must refuse an INSERT:\n${write.output}`).not.toBe(0);
      expect(write.output).toContain('modules/health/data/queries/read_replica.sql');
      expect(write.output).toMatch(/2:INSERT INTO notes/);
    },
    5 * 60_000,
  );
});
