import { describe, expect, it, vi } from 'vitest';
import type { CommandResult, runCommand } from './exec.js';
import { GO_INSTALL_RETRY_MS, GO_INSTALL_TRIES, GO_TOOLS, goInstall } from './go-tools.js';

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
    expect(sleep.mock.calls).toEqual([[GO_INSTALL_RETRY_MS[0]]]);
  });

  it.each([
    ['a connection reset', 'read tcp 10.0.0.2:51234->142.250.0.1:443: read: connection reset by peer'],
    ['an i/o timeout', 'dial tcp 142.250.0.1:443: i/o timeout'],
    ['a refused connection', 'dial tcp 142.250.0.1:443: connect: connection refused'],
    ['an unresolved host', 'dial tcp: lookup proxy.golang.org: no such host'],
    ['a client deadline', 'Get "https://proxy.golang.org/x/@v/list": context deadline exceeded'],
    ['a proxy 502', 'reading https://proxy.golang.org/x/@v/v1.0.0.zip: 502 Bad Gateway'],
    ['a proxy 503', 'reading https://proxy.golang.org/x/@v/v1.0.0.zip: 503 Service Unavailable'],
    ['a proxy 504', 'reading https://proxy.golang.org/x/@v/v1.0.0.zip: 504 Gateway Timeout'],
    ['a SERVFAIL lookup', 'dial tcp: lookup sum.golang.org on 127.0.0.53:53: server misbehaving'],
    ['an EAI_AGAIN lookup', 'dial tcp: lookup proxy.golang.org: Temporary failure in name resolution'],
    ['a kernel connect timeout', 'dial tcp 142.250.0.1:443: connect: connection timed out'],
    ['an unreachable network', 'dial tcp [2607:f8b0::1]:443: connect: network is unreachable'],
  ])('retries %s', async (_name, output) => {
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
    expect((error as Error).message).not.toMatch(/after \d+ tries/);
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

  it(`gives up after ${GO_INSTALL_TRIES} network failures, backing off between them, and says so`, async () => {
    const run = fakeRun(result(1, TLS_TIMEOUT), result(1, TLS_TIMEOUT), result(1, TLS_TIMEOUT), result(0, ''));
    const sleep = fakeSleep();
    await expect(goInstall(SPEC, run, sleep)).rejects.toThrow(
      `go install ${SPEC} failed (exit 1) after ${GO_INSTALL_TRIES} tries on a network error:\n${TLS_TIMEOUT}`,
    );
    expect(run).toHaveBeenCalledTimes(GO_INSTALL_TRIES);
    expect(sleep.mock.calls).toEqual(GO_INSTALL_RETRY_MS.map((ms) => [ms]));
  });

  it('pins three tries and the backoff between them', () => {
    expect(GO_INSTALL_TRIES).toBe(3);
    expect(GO_INSTALL_RETRY_MS).toEqual([5_000, 15_000]);
    expect(GO_INSTALL_RETRY_MS).toHaveLength(GO_INSTALL_TRIES - 1);
  });
});
