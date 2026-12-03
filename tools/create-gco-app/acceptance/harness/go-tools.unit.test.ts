import { describe, expect, it, vi } from 'vitest';
import { GO_NETWORK_RETRY_MS, GO_NETWORK_TRIES } from '../../src/scaffold/go-network.js';
import type { CommandResult, runCommand } from './exec.js';
import { GO_TOOLS, goInstall } from './go-tools.js';

const SPEC = GO_TOOLS['golangci-lint'];

/** The sum.golang.org failure gco-devkit#1590 was filed on, as `go install` prints it. */
const TLS_TIMEOUT =
  `go: ${SPEC}: verifying module: github.com/golangci/golangci-lint@v1.64.8: ` +
  'Get "https://sum.golang.org/lookup/github.com/golangci/golangci-lint@v1.64.8": net/http: TLS handshake timeout';

/** A real build failure: the compiler's own "unexpected EOF" must not read as a network error. */
const BUILD_ERROR = '# example.com/tool\n./main.go:9:1: syntax error: unexpected EOF, expected }';

function result(exitCode: number, output: string, timedOut = false): CommandResult {
  return { exitCode, output, stdout: '', stderr: output, timedOut, command: `go install ${SPEC}`, cwd: '/' };
}

/** A fake `runCommand` answering each call with the next result in `results`. */
function fakeRun(...results: CommandResult[]) {
  const run = vi.fn<typeof runCommand>();
  for (const r of results) run.mockResolvedValueOnce(r);
  return run;
}

function fakeSleep() {
  return vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
}

describe('goInstall retries a network failure and nothing else (gco-devkit#1590)', () => {
  it('runs go install once, with the pinned spec, when it succeeds', async () => {
    const run = fakeRun(result(0, ''));
    const sleep = fakeSleep();
    await goInstall(SPEC, run, sleep);
    expect(run.mock.calls).toEqual([['go', ['install', SPEC], { cwd: process.cwd(), timeout: 8 * 60_000 }]]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries after a sum.golang.org TLS handshake timeout, then succeeds', async () => {
    const run = fakeRun(result(1, TLS_TIMEOUT), result(0, ''));
    const sleep = fakeSleep();
    await goInstall(SPEC, run, sleep);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]).toEqual(run.mock.calls[0]);
    expect(sleep.mock.calls).toEqual([[GO_NETWORK_RETRY_MS[0]]]);
  });

  it('retries the HTTP/2 stream reset gco-devkit#1704 met on sum.golang.org', async () => {
    const output = 'reading https://sum.golang.org/tile/8/0/x218/326: stream error: stream ID 57; INTERNAL_ERROR; received from peer';
    const run = fakeRun(result(1, `go: ${SPEC}: ${output}`), result(0, ''));
    const sleep = fakeSleep();
    await goInstall(SPEC, run, sleep);
    expect(run).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('throws a build error at once, without retrying', async () => {
    const run = fakeRun(result(1, BUILD_ERROR), result(0, ''));
    const sleep = fakeSleep();
    await expect(goInstall(SPEC, run, sleep)).rejects.toThrow(
      `go install ${SPEC} failed (exit 1):\n${BUILD_ERROR}`,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('throws a build error met after a network retry, without retrying again', async () => {
    const run = fakeRun(result(1, TLS_TIMEOUT), result(1, BUILD_ERROR), result(0, ''));
    const sleep = fakeSleep();
    await expect(goInstall(SPEC, run, sleep)).rejects.toThrow(BUILD_ERROR);
    expect(run).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('does not retry a run the 8-minute timeout killed, whatever it printed', async () => {
    const run = fakeRun(result(124, TLS_TIMEOUT, true), result(0, ''));
    const sleep = fakeSleep();
    const error = await goInstall(SPEC, run, sleep).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(`go install ${SPEC} failed (exit 124):\n${TLS_TIMEOUT}`);
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('lets a spawn error through, without retrying', async () => {
    const spawnError = new Error('spawn go ENOENT');
    const run = vi.fn<typeof runCommand>();
    run.mockRejectedValueOnce(spawnError).mockResolvedValueOnce(result(0, ''));
    const sleep = fakeSleep();
    await expect(goInstall(SPEC, run, sleep)).rejects.toBe(spawnError);
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it(`gives up after ${GO_NETWORK_TRIES} network failures, backing off between them, and says so`, async () => {
    const run = fakeRun(result(1, TLS_TIMEOUT), result(1, TLS_TIMEOUT), result(1, TLS_TIMEOUT), result(0, ''));
    const sleep = fakeSleep();
    await expect(goInstall(SPEC, run, sleep)).rejects.toThrow(
      `go install ${SPEC} failed (exit 1) after ${GO_NETWORK_TRIES} tries on a network error:\n${TLS_TIMEOUT}`,
    );
    expect(run).toHaveBeenCalledTimes(GO_NETWORK_TRIES);
    expect(sleep.mock.calls).toEqual(GO_NETWORK_RETRY_MS.map((ms) => [ms]));
  });
});
