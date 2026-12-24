import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawn, execFile } = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn<(...args: unknown[]) => void>(),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn,
  execFile,
}));

import { pnpmRunner } from './create.js';
import {
  DECLINED_PAST_LIMIT,
  PNPM_LOOKUPS,
  TOO_YOUNG,
  fakeReleaseAge,
  pnpmLookupsFarGate,
} from './release-age/fake-deps.js';

// A child that prints `output` on stdout (and `errorOutput` on stderr) and exits with `code`.
function childPrinting(output: string, code: number, errorOutput = ''): () => EventEmitter {
  return () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    setImmediate(() => {
      if (errorOutput !== '') child.stderr.emit('data', Buffer.from(errorOutput));
      if (output !== '') child.stdout.emit('data', Buffer.from(output));
      child.emit('close', code);
    });
    return child;
  };
}

const environment = { set: {}, unset: [] };

describe("create-gco-app's install waits out the release-age race (gco-devkit#1372)", () => {
  afterEach(() => {
    spawn.mockReset();
    execFile.mockReset();
    vi.restoreAllMocks();
  });

  it('passes the output through, then retries the identical install once the named version passes the gate', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const writeError = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    spawn
      .mockImplementationOnce(childPrinting(TOO_YOUNG, 1, 'WARN deprecated subdependency'))
      .mockImplementationOnce(childPrinting('Done', 0));
    const { deps, sleeps, logs } = fakeReleaseAge();
    await pnpmRunner(deps)('/project', ['install'], environment);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1]).toEqual(spawn.mock.calls[0]);
    // Piped, not inherited: an inherited stdout leaves nothing to read, and the retry would never fire. No stdin: on
    // a terminal's, pnpm prompts about the young version instead of printing the error the retry reads.
    expect(spawn.mock.calls[0]?.[2]).toMatchObject({ stdio: ['ignore', 'pipe', 'pipe'] });
    expect(writeError.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain(
      'WARN deprecated subdependency',
    );
    expect(sleeps).toHaveLength(1);
    expect(logs[0]).toMatch(
      /^waiting \d+ s for @sentry\/core@11\.12\.0 to pass the release-age gate/,
    );
    // The developer still sees pnpm's own output, error included.
    expect(write.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain(TOO_YOUNG);
  });

  it('fails as before on any other error, without retrying', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    spawn.mockImplementationOnce(
      childPrinting('[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/nope', 1),
    );
    const { deps, sleeps } = fakeReleaseAge();
    await expect(pnpmRunner(deps)('/project', ['install'], environment)).rejects.toThrow(
      'pnpm install exited with code 1',
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('by default asks pnpm in the project, with the install environment, and explains on stderr', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const explain = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    execFile.mockImplementation(pnpmLookupsFarGate);
    spawn.mockImplementationOnce(childPrinting(TOO_YOUNG, 1));
    await expect(
      pnpmRunner()('/project', ['install'], { set: { GCO_MARKER: 'install-env' }, unset: [] }),
    ).rejects.toThrow('pnpm install exited with code 1');
    expect(execFile.mock.calls.map((call) => call[1])).toEqual(PNPM_LOOKUPS);
    for (const call of execFile.mock.calls) {
      expect(call[2]).toMatchObject({ cwd: '/project', env: { GCO_MARKER: 'install-env' } });
    }
    expect(explain).toHaveBeenCalledWith(expect.stringMatching(DECLINED_PAST_LIMIT));
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('never retries a command other than install, which keeps the terminal', async () => {
    spawn.mockImplementationOnce(childPrinting('', 1));
    const { deps, sleeps } = fakeReleaseAge();
    await expect(pnpmRunner(deps)('/project', ['openapi:codegen'], environment)).rejects.toThrow(
      'pnpm openapi:codegen exited with code 1',
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[2]).toMatchObject({ stdio: 'inherit' });
    expect(sleeps).toEqual([]);
  });
});
