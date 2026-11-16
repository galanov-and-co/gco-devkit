/**
 * Unit coverage for `runCommand`'s process-group ownership.
 *
 * The suite's checks are process TREES — `pnpm run x` forks the tool that does
 * the work — so a timeout that kills only the direct child leaves the
 * grandchild running. That orphan is not merely a leak: it inherits stdout, and
 * Node's `'close'` waits for the stdio pipes as well as the child, so the
 * `runCommand` promise never settles and the test hangs to the 15-minute
 * `testTimeout`. Every row below pins one part of the fix.
 *
 * These rows spawn real processes, so they are deliberately cheap: explicit
 * sub-second `timeout` values and one `sleep` per row.
 *
 * **The sweep must not depend on a row passing.** Registration happens in the
 * CHILD, at spawn time: the shell writes its own pid and its grandchild's into
 * a pid file before it blocks, and `afterAll` sweeps whatever pid files exist.
 * An earlier version registered the pid from the resolved `CommandResult`,
 * which is unreachable in exactly the case the sweep exists for — when the
 * group kill regresses, the row hangs and never reaches registration. Measured:
 * that version leaked four `sleep` processes to PID 1 on a mutated `exec.ts`.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import {
  killProcessGroup,
  liveProcessGroupPids,
  runCommand,
} from './exec.js';

/** Scratch space for pid files and generated drivers; removed in afterAll. */
const WORK_DIR = mkdtempSync(join(tmpdir(), 'gco-exec-unit-'));

/** One file per spawned shell, written by that shell itself. */
const PID_DIR = join(WORK_DIR, 'pids');
mkdirSync(PID_DIR);

/**
 * A duration no other process on a shared dev host plausibly sleeps for. The
 * sweep matches on it before signalling anything, so a recycled pid can never
 * be mistaken for one of ours.
 */
const SLEEP_MARKER = 'sleep 3617';

/**
 * Fork a long-lived grandchild, record both pids, then block.
 *
 * `sleep` inherits the shell's stdout — only the `echo` is redirected — so the
 * grandchild is what holds the pipe open after the direct child is killed, the
 * exact shape that used to hang the promise. Both pids are recorded because
 * `$$` (the shell) is the process-group leader and `$!` (the sleep) is the
 * orphan; a regression can leak either, and both carry the marker.
 */
const GRANDCHILD_SCRIPT = `${SLEEP_MARKER} & echo "$$ $!" > "$GCO_PIDFILE"; wait`;

interface SpawnedPids {
  /** The direct child — process-group leader under `detached`. */
  readonly shell: number;
  /** The grandchild the group kill has to reach. */
  readonly grandchild: number;
}

function pidFileFor(name: string): string {
  return join(PID_DIR, name);
}

/** The full command line of `pid`, or '' when the pid is not in use. */
function commandOf(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
      encoding: 'utf-8',
    }).trim();
  } catch {
    return '';
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the pid exists but belongs to another user — still alive.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Poll for a pid file. `context` supplies diagnostics when it never lands. */
async function readPids(
  file: string,
  context: () => string = () => '',
): Promise<SpawnedPids> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const raw = await readFile(file, 'utf-8').catch(() => '');
    const parts = raw.trim().split(/\s+/);
    const shell = Number(parts[0]);
    const grandchild = Number(parts[1]);
    if (Number.isInteger(shell) && Number.isInteger(grandchild)) {
      return { shell, grandchild };
    }
    await delay(25);
  }
  throw new Error(`no pids reported at ${file}\n${context()}`);
}

/** Poll until `pid` is gone, up to `budgetMs`. Signal delivery is not instant. */
async function waitForExit(pid: number, budgetMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await delay(50);
  }
  return !isAlive(pid);
}

interface Driver {
  readonly process: ChildProcess;
  readonly pidFile: string;
  /** Everything the driver wrote, for failure messages. */
  readonly output: () => string;
  readonly closed: Promise<void>;
}

/**
 * Write and start a driver process that imports `exec.ts` and spawns a marked
 * grandchild through `runCommand`. `epilogue` is appended to the driver source.
 *
 * `process.execPath` on the .ts source — Node strips types natively, so no
 * runner is involved. Any wrapper (`tsx`, `pnpm exec`) makes the real driver a
 * GRANDCHILD, and a signal aimed at the driver then lands on the wrapper:
 * measured, that variant reaped the sleep for unrelated reasons and passed with
 * the reapers removed. A direct child is what makes these rows honest.
 */
async function startDriver(name: string, epilogue = ''): Promise<Driver> {
  const driverPath = join(WORK_DIR, `${name}.driver.ts`);
  const pidFile = pidFileFor(name);
  const execModule = new URL('exec.ts', import.meta.url).href;

  await writeFile(
    driverPath,
    `import { statSync } from 'node:fs';\n` +
      `import { runCommand } from ${JSON.stringify(execModule)};\n` +
      `const pidFile = ${JSON.stringify(pidFile)};\n` +
      `void runCommand('sh', ['-c', ${JSON.stringify(GRANDCHILD_SCRIPT)}], {\n` +
      `  cwd: ${JSON.stringify(WORK_DIR)},\n` +
      `  timeout: 120_000,\n` +
      `  env: { GCO_PIDFILE: pidFile },\n` +
      `}).catch(() => {});\n` +
      epilogue,
    'utf-8',
  );

  const child = spawn(process.execPath, [driverPath], { cwd: WORK_DIR });
  let output = '';
  const collect = (chunk: Buffer): void => {
    output += chunk.toString('utf-8');
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  return {
    process: child,
    pidFile,
    output: () => output,
    closed: new Promise<void>((resolve) => {
      child.on('close', () => {
        resolve();
      });
    }),
  };
}

afterAll(async () => {
  // Never a pattern kill. Every pid here was written by a shell this file
  // spawned, and `ps` must still show our unique marker before we signal it —
  // so a pid recycled since the row ran cannot be hit.
  for (const file of await readdir(PID_DIR)) {
    const raw = await readFile(join(PID_DIR, file), 'utf-8').catch(() => '');
    for (const part of raw.trim().split(/\s+/)) {
      const pid = Number(part);
      if (!Number.isInteger(pid) || pid <= 1) continue;
      if (!commandOf(pid).includes(SLEEP_MARKER)) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Raced us to exit — nothing to clean up.
      }
    }
  }
  await rm(WORK_DIR, { recursive: true, force: true });
});

describe('runCommand timeout', () => {
  it('group-kills the GRANDCHILD, not just the direct child', async () => {
    const pidFile = pidFileFor('timeout-kill');
    const result = await runCommand('sh', ['-c', GRANDCHILD_SCRIPT], {
      cwd: WORK_DIR,
      timeout: 1_000,
      env: { GCO_PIDFILE: pidFile },
    });
    expect(result.timedOut).toBe(true);

    const { grandchild } = await readPids(pidFile);
    expect(
      await waitForExit(grandchild),
      `grandchild ${grandchild} survived the timeout: ${commandOf(grandchild)}`,
    ).toBe(true);
  });

  it('settles even while a grandchild holds the stdout pipe open', async () => {
    const started = Date.now();
    const result = await runCommand('sh', ['-c', GRANDCHILD_SCRIPT], {
      cwd: WORK_DIR,
      timeout: 1_000,
      env: { GCO_PIDFILE: pidFileFor('timeout-settle') },
    });
    const elapsed = Date.now() - started;

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
    // Before the group kill this promise never settled at all; the row failed
    // by hitting vitest's own timeout. The bound makes that failure explicit.
    expect(elapsed).toBeLessThan(20_000);
  });
});

/**
 * A scaffold command that stops at a prompt must fail fast with its own output,
 * the way it does in CI or for a user with no terminal — never wait out the
 * row's timeout (gco-devkit#1272: two `lint:astro` rows each burned 480 s and
 * reported only the timeout). Nothing in the suite writes to a child's stdin,
 * so the child gets none: every reader below must see EOF at once.
 *
 * Each row's `timeout` is far above the bound it asserts, so a regression
 * shows as `timedOut: true` with the elapsed time, not as a vitest timeout.
 */
describe('runCommand stdin', () => {
  const STDIN_TIMEOUT_MS = 15_000;
  const EOF_BOUND_MS = 5_000;

  it('a child reading stdin to the end sees EOF at once', async () => {
    const started = Date.now();
    const result = await runCommand(
      process.execPath,
      ['-e', "process.stdin.resume(); process.stdin.on('end', () => console.log('stdin-eof'))"],
      { cwd: WORK_DIR, timeout: STDIN_TIMEOUT_MS },
    );
    const elapsed = Date.now() - started;

    expect(result.timedOut, `waited ${elapsed} ms on stdin`).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('stdin-eof');
    expect(elapsed).toBeLessThan(EOF_BOUND_MS);
  });

  it('a prompt fails fast with its own exit code and message, not the timeout', async () => {
    const started = Date.now();
    const result = await runCommand(
      'sh',
      ['-c', 'printf "Continue? "; read -r answer || { echo "prompt got no input" >&2; exit 3; }; echo "answered $answer"'],
      { cwd: WORK_DIR, timeout: STDIN_TIMEOUT_MS },
    );
    const elapsed = Date.now() - started;

    expect(result.timedOut, `waited ${elapsed} ms at the prompt`).toBe(false);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain('prompt got no input');
    expect(elapsed).toBeLessThan(EOF_BOUND_MS);
  });

  it('a grandchild inherits the closed stdin too', async () => {
    // `pnpm run x` is the direct child; the tool that prompts is its child.
    const started = Date.now();
    const result = await runCommand(
      'sh',
      ['-c', 'sh -c "cat >/dev/null; echo grandchild-eof"'],
      { cwd: WORK_DIR, timeout: STDIN_TIMEOUT_MS },
    );
    const elapsed = Date.now() - started;

    expect(result.timedOut, `waited ${elapsed} ms on stdin`).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('grandchild-eof');
    expect(elapsed).toBeLessThan(EOF_BOUND_MS);
  });
});

describe('live process-group set', () => {
  it('tracks a running child and prunes it on close', async () => {
    const pending = runCommand('sh', ['-c', 'echo $$; sleep 1'], {
      cwd: WORK_DIR,
      timeout: 20_000,
    });
    await delay(250);
    const duringRun = liveProcessGroupPids();

    const result = await pending;
    const pid = Number(result.stdout.trim());

    expect(Number.isInteger(pid)).toBe(true);
    expect(duringRun).toContain(pid);
    // Unpruned entries are what let a later reap signal a RECYCLED pgid: a
    // group id stays reserved only while the group is non-empty.
    expect(liveProcessGroupPids()).not.toContain(pid);
  });

  it('does not track a spawn that never produced a pid', async () => {
    const before = liveProcessGroupPids();

    await expect(
      runCommand('gco-acceptance-no-such-binary', [], {
        cwd: WORK_DIR,
        timeout: 5_000,
      }),
    ).rejects.toThrow(/Failed to spawn/);

    expect(liveProcessGroupPids()).toEqual(before);
  });
});

describe('abort and crash reapers', () => {
  /**
   * The signal path cannot be exercised in-process — a SIGINT handler that
   * re-raises would take the vitest worker down with it. So this row drives a
   * REAL child process that imports `exec.ts` and signals it.
   *
   * `detached` means a terminal Ctrl-C never reaches the grandchild, and
   * `afterAll` does not run on a signal, so without the handler the grandchild
   * outlives the run. Awaiting `closed` additionally pins the re-raise: a
   * handler that reaped but never re-raised would leave the driver alive.
   */
  it('SIGINT reaps the grandchild and the driver still exits', async () => {
    const driver = await startDriver('sigint');
    try {
      const { grandchild } = await readPids(driver.pidFile, driver.output);

      driver.process.kill('SIGINT');

      expect(
        await waitForExit(grandchild),
        `grandchild ${grandchild} survived SIGINT: ${commandOf(grandchild)}`,
      ).toBe(true);
      await driver.closed;
    } finally {
      driver.process.kill('SIGKILL');
    }
  }, 45_000);

  /**
   * The `'exit'` reaper covers the crash/OOM path, where `afterAll` never runs.
   * It needs its own row because Node's DEFAULT signal disposition does not run
   * `'exit'` handlers (measured: the process leaves with 130 and the handler
   * never fires) — so the SIGINT row above cannot reach this code, and deleting
   * the `'exit'` reaper left every other row green.
   *
   * The driver therefore calls a real `process.exit(0)` with the child still
   * live, which is what a crashed fork does.
   */
  it('a hard process.exit reaps the grandchild', async () => {
    const driver = await startDriver(
      'exit',
      // Exit only once the shell has reported, so the child is guaranteed to be
      // registered — otherwise the row could pass on a race instead of the reap.
      `const timer = setInterval(() => {\n` +
        `  try {\n` +
        `    if (statSync(pidFile).size > 0) { clearInterval(timer); process.exit(0); }\n` +
        `  } catch { /* not written yet */ }\n` +
        `}, 25);\n`,
    );
    try {
      const { grandchild } = await readPids(driver.pidFile, driver.output);
      await driver.closed;

      expect(
        await waitForExit(grandchild),
        `grandchild ${grandchild} survived the driver's exit: ${commandOf(grandchild)}`,
      ).toBe(true);
    } finally {
      driver.process.kill('SIGKILL');
    }
  }, 45_000);
});

describe('killProcessGroup', () => {
  it('does not throw when the group has already exited', async () => {
    const result = await runCommand('sh', ['-c', 'echo $$'], {
      cwd: WORK_DIR,
      timeout: 20_000,
    });
    const pid = Number(result.stdout.trim());
    expect(Number.isInteger(pid)).toBe(true);

    // Guard the call below: prove the pid is unused FIRST, so this row can
    // never signal a group the pid was recycled into.
    let probe: NodeJS.ErrnoException | undefined;
    try {
      process.kill(pid, 0);
    } catch (err) {
      probe = err as NodeJS.ErrnoException;
    }
    expect(probe?.code).toBe('ESRCH');

    // An escaping ESRCH would be an uncaught exception: the timeout callback
    // that calls this sits outside the promise executor's try scope.
    expect(() => killProcessGroup(pid)).not.toThrow();
    expect(killProcessGroup(pid)).toBe(false);
  });
});
