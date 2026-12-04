import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { runGoModTidy, type GoModTidyExec } from './go-mod-tidy.js';
import { GO_NETWORK_RETRY_MS, GO_NETWORK_TRIES } from './go-network.js';

const DIR = '/project/server/api';

/** The sum.golang.org failure gco-devkit#1704 was filed on, as Node's execFile reports `go mod tidy`'s exit. */
const STREAM_RESET = new Error(
  'Command failed: go mod tidy\n' +
    'go: verifying module: github.com/testcontainers/testcontainers-go/modules/postgres@v0.43.0: ' +
    'reading https://sum.golang.org/tile/8/0/x218/326: stream error: stream ID 57; INTERNAL_ERROR; received from peer',
);

/** What execFile throws when `go` is not on PATH. */
const GO_MISSING = Object.assign(new Error('spawn go ENOENT'), { code: 'ENOENT' });

/** A module error no retry can fix. */
const BAD_MODULE = new Error(
  'Command failed: go mod tidy\ngo: example.com/api imports example.com/missing: cannot find module providing package example.com/missing',
);

/** A fake exec answering each call with the next outcome: `undefined` succeeds, an Error throws. */
function fakeExec(...outcomes: (Error | undefined)[]) {
  const exec = vi.fn<GoModTidyExec>();
  for (const outcome of outcomes) {
    if (outcome) exec.mockRejectedValueOnce(outcome);
    else exec.mockResolvedValueOnce(undefined);
  }
  return exec;
}

function fakeSleep() {
  return vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
}

describe('runGoModTidy retries a network failure and warns on the rest (gco-devkit#1704)', () => {
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('runs go mod tidy once, in the component, and says nothing when it succeeds', async () => {
    const exec = fakeExec(undefined);
    const sleep = fakeSleep();
    await runGoModTidy(DIR, exec, sleep);
    expect(exec.mock.calls).toEqual([[DIR]]);
    expect(sleep).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('retries after the sum.golang.org stream reset, then succeeds with only the retry notice', async () => {
    const exec = fakeExec(STREAM_RESET, undefined);
    const sleep = fakeSleep();
    await runGoModTidy(DIR, exec, sleep);
    expect(exec.mock.calls).toEqual([[DIR], [DIR]]);
    expect(sleep.mock.calls).toEqual([[GO_NETWORK_RETRY_MS[0]]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(
      `go mod tidy failed on the network for ${DIR} (try 1); retrying in ${GO_NETWORK_RETRY_MS[0]} ms`,
    );
  });

  it(`gives up after ${GO_NETWORK_TRIES} network failures, backing off between them, warns and continues`, async () => {
    const exec = fakeExec(STREAM_RESET, STREAM_RESET, STREAM_RESET, undefined);
    const sleep = fakeSleep();
    await expect(runGoModTidy(DIR, exec, sleep)).resolves.toBeUndefined();
    expect(exec).toHaveBeenCalledTimes(GO_NETWORK_TRIES);
    expect(sleep.mock.calls).toEqual(GO_NETWORK_RETRY_MS.map((ms) => [ms]));
    expect(warn.mock.calls.at(-1)?.[0]).toBe(
      `go mod tidy failed for ${DIR} after ${GO_NETWORK_TRIES} tries on a network error: ${STREAM_RESET.message}`,
    );
  });

  it('warns once and continues when go is missing, without retrying', async () => {
    const exec = fakeExec(GO_MISSING, undefined);
    const sleep = fakeSleep();
    await expect(runGoModTidy(DIR, exec, sleep)).resolves.toBeUndefined();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([[`go mod tidy failed for ${DIR}: spawn go ENOENT`]]);
  });

  it('warns once and continues on a module error, without retrying', async () => {
    const exec = fakeExec(BAD_MODULE, undefined);
    const sleep = fakeSleep();
    await expect(runGoModTidy(DIR, exec, sleep)).resolves.toBeUndefined();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([[`go mod tidy failed for ${DIR}: ${BAD_MODULE.message}`]]);
  });

  it('warns on a module error met after a network retry, without retrying again', async () => {
    const exec = fakeExec(STREAM_RESET, BAD_MODULE, undefined);
    const sleep = fakeSleep();
    await runGoModTidy(DIR, exec, sleep);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.at(-1)).toEqual([`go mod tidy failed for ${DIR}: ${BAD_MODULE.message}`]);
  });

  it('warns once on a non-Error rejection, without retrying', async () => {
    const exec = vi.fn<GoModTidyExec>().mockRejectedValueOnce('boom');
    const sleep = fakeSleep();
    await runGoModTidy(DIR, exec, sleep);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([[`go mod tidy failed for ${DIR}: boom`]]);
  });
});
