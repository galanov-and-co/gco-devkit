/**
 * The real `go mod tidy` on a generated Go service, the one place the default suite runs it (gco-devkit#919).
 *
 * Every other scaffold of this suite reaches the `go` stand-in vitest.config.ts puts first on PATH, which answers
 * `go mod tidy` by writing nothing. Here the stand-in is taken off PATH, so a template change that breaks tidy (a
 * `require` with no such version, an import no module provides, a `go` directive above the toolchain) fails a gate
 * by name instead of only warning in a create. `go list -deps -test ./...` then resolves every package and test
 * import of the tidied service with the module graph read-only, which proves the go.mod and go.sum tidy wrote are
 * complete. It does not compile: `go vet ./...` on a cold build cache outlived 30 s in the CI shard (job
 * 133278977539), against 2.3 s for this. The service is scaffolded once per Go variant the templates branch on: bound
 * to Postgres (`hasPostgres`) and stateless.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from './create.js';

const STAND_IN_DIR = path.join(import.meta.dirname, '..', 'test-support', 'go-stand-in');

/** This suite's PATH without the stand-in: the real go. */
const REAL_PATH = (process.env['PATH'] ?? '')
  .split(path.delimiter)
  .filter((entry) => entry !== STAND_IN_DIR)
  .join(path.delimiter);

/**
 * The budget of `go mod tidy` on a cold module cache, the case a new or reclaimed fleet runner meets. Measured on a
 * 10-core laptop with Go 1.26.11 and empty module and build caches (gco-devkit#919 evidence, c1/): quiet, 13.9 s
 * for the Postgres-bound service and 0.1 s for the stateless one after it; beside 30 busy loops, with the load
 * average near 40, 253.8 s and 0.1 s. Budget: 2 x 253.8 s, rounded up to the next 30 s. On a warm cache, the usual
 * case, tidy takes under a second.
 */
const TIDY_TIMEOUT = 540_000;
/**
 * The budget of `go list -deps -test ./...` after tidy: measured as above, 0.8 s quiet and 2.3 s beside 30 busy loops
 * for the first service. Budget: 2 x 2.3 s, rounded up to the next 30 s.
 */
const LIST_TIMEOUT = 30_000;
/** The scaffold before them takes about 2 s; this leaves either step's own budget to fail first, by name. */
const TEST_TIMEOUT = TIDY_TIMEOUT + LIST_TIMEOUT + 30_000;

interface GoResult {
  code: number | string | null;
  output: string;
}

/** Run the real go; never throws. A killed run reports `killed` as its code. */
function realGo(args: string[], cwd: string, timeout: number): Promise<GoResult> {
  return new Promise((resolve) => {
    execFile(
      'go',
      args,
      { cwd, env: { ...process.env, PATH: REAL_PATH }, timeout, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`;
        if (error === null) resolve({ code: 0, output });
        else if (error.killed) resolve({ code: 'killed', output });
        else resolve({ code: error.code ?? null, output: `${output}${error.message}` });
      },
    );
  });
}

/** What a failed step says, by name, with go's own output. */
function failure(step: string, variant: string, result: GoResult, timeout: number): string {
  const how =
    result.code === 'killed'
      ? `was killed: it outlived its ${timeout} ms budget`
      : result.code === 'ENOENT'
        ? 'could not start: the real go is not on PATH, and this test needs it'
        : `exited ${String(result.code)}`;
  return `\`go ${step}\` on the generated ${variant} Go service ${how}\n${result.output}`;
}

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'cga-go-mod-tidy-real-'));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('the real go mod tidy on a generated Go service', () => {
  it.each<[string, { postgres?: string[] }]>([
    ['Postgres-bound', { postgres: ['main'] }],
    ['stateless', {}],
  ])(
    'tidies the %s service, whose every package and test import then resolves',
    async (variant, databases) => {
      const targetDir = path.join(scratch, variant.toLowerCase().replace(/[^a-z]/g, ''));
      await createProject({
        projectName: 'tidy-proof',
        org: 'test-org',
        domain: 'tidy-proof.dev',
        targetDir,
        components: { go: ['svc'] },
        databases,
        install: false,
        git: false,
        seedWiki: false,
        // The stand-in would answer it; the real one runs below, where its result is asserted.
        goModTidy: false,
      });
      const service = path.join(targetDir, 'server', 'svc');

      const tidy = await realGo(['mod', 'tidy'], service, TIDY_TIMEOUT);
      expect(tidy.code, failure('mod tidy', variant, tidy, TIDY_TIMEOUT)).toBe(0);
      expect((await stat(path.join(service, 'go.sum'))).size, 'go mod tidy wrote an empty go.sum').toBeGreaterThan(0);

      const list = await realGo(['list', '-mod=readonly', '-deps', '-test', './...'], service, LIST_TIMEOUT);
      expect(list.code, failure('list -mod=readonly -deps -test ./...', variant, list, LIST_TIMEOUT)).toBe(0);
    },
    TEST_TIMEOUT,
  );
});
