// The live tier's pid capture (D3, Phase 9 E2), on the real `ps`: the test's own `sleep` child is captured as one
// line `pid<TAB>lstart<TAB>command`, an exited child writes nothing, a non-C locale still writes C-locale fields, and
// with no `ps` to run both reads throw a plain error naming procps.
import type * as ChildProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ calls: [] as { env?: NodeJS.ProcessEnv }[] }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  return {
    ...actual,
    spawnSync: ((...args: Parameters<typeof actual.spawnSync>) => {
      const options = args.find(
        (arg): arg is ChildProcess.SpawnSyncOptions =>
          typeof arg === 'object' && arg !== null && !Array.isArray(arg),
      );
      spawned.calls.push({ ...(options?.env ? { env: options.env } : {}) });
      return actual.spawnSync(...args);
    }) as typeof actual.spawnSync,
  };
});

const {
  alive,
  appendCaptured,
  captureVendor,
  descendants,
  innermost,
  listProcesses,
  runningCommand,
  stillRunning,
  survivors,
  until,
  untilExited,
  vendorTracker,
} = await import('../live/processes.js');

/** `ps -ww -o <field>= -p <pid>` in the C locale, trimmed, through the real module, so the mock records nothing. */
async function reference(field: 'lstart' | 'command', pid: number): Promise<string> {
  const actual = await vi.importActual<typeof ChildProcess>('node:child_process');
  return actual
    .spawnSync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    })
    .stdout.trim();
}

let dir: string;
let file: string;
const children: ChildProcess.ChildProcess[] = [];

const sleeper = () => {
  const child = spawn('sleep', ['30']);
  children.push(child);
  return child;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-processes-'));
  file = join(dir, 'pids');
  writeFileSync(file, '');
  vi.stubEnv('AGENT_LIVE_PIDS', file);
  spawned.calls.length = 0;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  // The whole tree, children first: a killed parent's children would leave its descendants and outlive the test.
  const exits: Promise<unknown>[] = [];
  for (const child of children.splice(0)) {
    if (child.pid !== undefined)
      for (const entry of descendants(child.pid).reverse()) {
        try {
          process.kill(entry.pid, 'SIGKILL');
        } catch {
          // Exited since the listing.
        }
      }
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
      exits.push(new Promise((resolve) => child.once('exit', resolve)));
    child.kill('SIGKILL');
  }
  // A signalled child is listed until it dies and is reaped, which a loaded host can defer past the next test's first
  // `ps`; that test would then list it beside its own (`sleep 30` twice). Its descendants are no longer this
  // process's once it has gone.
  await Promise.all(exits);
  rmSync(dir, { recursive: true, force: true });
});

describe('appendCaptured (D3)', () => {
  it("captures the test's own sleep child as one line pid<TAB>lstart<TAB>command", async () => {
    const child = sleeper();
    const pid = child.pid!;
    expect(appendCaptured(pid)).toEqual({ appended: true });
    const text = readFileSync(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    const lines = text.split('\n').slice(0, -1);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.split('\t')).toEqual([
      String(pid),
      await reference('lstart', pid),
      await reference('command', pid),
    ]);
  });

  it('writes nothing for a child that has exited, and says so', async () => {
    const child = spawn('true');
    await new Promise((resolve) => child.once('exit', resolve));
    const before = readFileSync(file);
    const result = appendCaptured(child.pid!);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(result.appended).toBe(false);
    expect(!result.appended && result.reason === 'exited').toBe(true);
  });

  it('reads the C locale whatever the test process sets', async () => {
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8');
    const child = sleeper();
    const pid = child.pid!;
    spawned.calls.length = 0;
    expect(appendCaptured(pid)).toEqual({ appended: true });
    const recorded = [...spawned.calls];
    const [, lstart, command] = readFileSync(file, 'utf8').replace(/\n$/, '').split('\t');
    expect(lstart).toBe(await reference('lstart', pid));
    expect(command).toBe(await reference('command', pid));
    expect(recorded.length).toBeGreaterThan(0);
    for (const call of recorded) expect(call.env?.['LC_ALL']).toBe('C');
  });
});

describe('captureVendor and vendorTracker (a vendor process the SDK spawned, found by its command line)', () => {
  /** The pid of each line of the file, in the order written. */
  const written = () =>
    readFileSync(file, 'utf8')
      .split('\n')
      .slice(0, -1)
      .map((line) => Number(line.split('\t')[0]));

  it('write one line a process, however often and by whichever of the two it is read', () => {
    const tracker = vendorTracker('sleep 30');
    const first = sleeper().pid!;
    // Read by captureVendor() alone: the tracker has not been polled.
    captureVendor('sleep 30');
    expect(written()).toEqual([first]);
    captureVendor('sleep 30');
    expect(tracker.pids()).toEqual([first]);
    expect(written()).toEqual([first]);
    const second = sleeper().pid!;
    // Read by the tracker alone: captureVendor() has not run since it started.
    expect(tracker.pids().sort()).toEqual([first, second].sort());
    expect(written()).toEqual([first, second]);
    captureVendor('sleep 30');
    expect(written()).toEqual([first, second]);
    for (const line of readFileSync(file, 'utf8').split('\n').slice(0, -1))
      expect(line.split('\t')[2]).toBe('sleep 30');
  });

  it('captureVendor() reads no process list when no file is named', () => {
    vi.stubEnv('AGENT_LIVE_PIDS', '');
    sleeper();
    spawned.calls.length = 0;
    captureVendor('sleep 30');
    expect(spawned.calls).toEqual([]);
  });

  it('vendorTracker() lists and writes only what started after it was made', () => {
    sleeper();
    const tracker = vendorTracker('sleep 30');
    expect(tracker.pids()).toEqual([]);
    const later = sleeper().pid!;
    expect(tracker.pids()).toEqual([later]);
    expect(written()).toEqual([later]);
  });
});

describe('untilExited (a teardown waits for what a child left running)', () => {
  const entryOf = (child: ChildProcess.ChildProcess) =>
    listProcesses().find((entry) => entry.pid === child.pid)!;

  it('waits for a listed process that exits by itself, and kills none', async () => {
    // `cat` runs until its input ends, so the test ends it by an event, with no clock.
    const child = spawn('cat', { stdio: ['pipe', 'ignore', 'ignore'] });
    children.push(child);
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    );
    const entry = entryOf(child);
    const waiting = untilExited([entry], 10_000);
    expect(alive(entry.pid)).toBe(true);
    child.stdin.end();
    expect(await waiting).toEqual([]);
    // It waited: the process is gone. It killed none: the child ended with its own exit code, by no signal.
    expect(alive(entry.pid)).toBe(false);
    expect(await exited).toEqual({ code: 0, signal: null });
  });

  it('kills one still running after the bound, and names it', async () => {
    const entry = entryOf(sleeper());
    expect(await untilExited([entry], 100)).toEqual([entry]);
    expect(alive(entry.pid)).toBe(false);
  });

  it('kills the rest when one exits between the listing and its kill, and names both', async () => {
    const gone = entryOf(sleeper());
    const kept = entryOf(sleeper());
    const kill = process.kill.bind(process);
    // The first exits on its own just before its kill arrives: the kill finds no such process.
    const spy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid !== gone.pid || signal !== 'SIGKILL') return kill(pid, signal);
      kill(pid, 'SIGKILL');
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });
    try {
      expect(await untilExited([gone, kept], 100)).toEqual([gone, kept]);
    } finally {
      spy.mockRestore();
    }
    expect(alive(kept.pid)).toBe(false);
  });

  it('throws a kill refused for any reason but a process gone', async () => {
    const entry = entryOf(sleeper());
    const spy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal !== 'SIGKILL') return true;
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });
    try {
      await expect(untilExited([entry], 100)).rejects.toThrow('kill EPERM');
    } finally {
      spy.mockRestore();
    }
  });

  it('kills no process whose pid now runs another command', async () => {
    const child = sleeper();
    const entry = { ...entryOf(child), command: 'another command' };
    expect(await untilExited([entry], 100)).toEqual([entry]);
    expect(alive(child.pid!)).toBe(true);
  });

  it('kills no process whose pid now runs the same command started at another time', async () => {
    const child = sleeper();
    const entry = { ...entryOf(child), lstart: 'Thu Jan  1 00:00:00 1970' };
    expect(await untilExited([entry], 100)).toEqual([entry]);
    expect(alive(child.pid!)).toBe(true);
  });
});

describe('listProcesses and stillRunning (a recycled pid is another process)', () => {
  it('lists each process with its start time as `ps -o lstart=` prints it', async () => {
    const child = sleeper();
    const entry = listProcesses().find((e) => e.pid === child.pid)!;
    expect(entry).toMatchObject({ ppid: process.pid, command: 'sleep 30' });
    expect(entry.lstart).toBe(await reference('lstart', child.pid!));
  });

  it('keeps an entry only while its pid runs the same command from the same start', () => {
    const child = sleeper();
    const entry = listProcesses().find((e) => e.pid === child.pid)!;
    const moved = { ...entry, lstart: 'Thu Jan  1 00:00:00 1970' };
    const other = { ...entry, command: 'sleep 31' };
    expect(stillRunning([entry, moved, other])).toEqual([entry]);
    child.kill('SIGKILL');
  });

  it('keeps none whose pid has exited', async () => {
    const child = spawn('sleep', ['0.1']);
    children.push(child);
    const entry = listProcesses().find((e) => e.pid === child.pid)!;
    await new Promise((resolve) => child.once('exit', resolve));
    expect(stillRunning([entry])).toEqual([]);
  });
});

describe('runningCommand and innermost (a sandbox wraps the shell, and its `$$` is not a host pid)', () => {
  // The outer shell's argv ends with the command too, as a sandbox's wrapper does; the inner shell runs it.
  const command = 'sleep 30; :';
  const wrapped = () => {
    const child = spawn('sh', ['-c', 'sh -c "$0"; :', command]);
    children.push(child);
    return child;
  };
  /**
   * The outer and the inner shell, once the inner one has exec'd. Forked but not yet exec'd, the inner
   * shell still shows the outer one's argv, which ends with the command too, so a count alone can catch it.
   */
  const settled = async (): Promise<ReturnType<typeof runningCommand>> => {
    let running: ReturnType<typeof runningCommand> = [];
    const ready = await until(() => {
      running = runningCommand(process.pid, command);
      return running.length === 2 && running.some((entry) => entry.command === `sh -c ${command}`);
    }, 5_000);
    expect(ready).toBe(true);
    return running;
  };

  it("lists the root's descendants whose command ends with it, and innermost keeps the one that runs it", async () => {
    const child = wrapped();
    const running = await settled();
    expect(running.map((entry) => entry.pid)).toContain(child.pid);
    const inner = innermost(running);
    expect(inner).toHaveLength(1);
    expect(inner[0]).toMatchObject({ ppid: child.pid, command: `sh -c ${command}` });
  });

  it('lists none under another root, and none once the command has exited', async () => {
    const child = wrapped();
    const captured = await settled();
    expect(runningCommand(child.pid! + 1_000_000, command)).toEqual([]);
    // The inner shell and its `sleep`, by pid; the outer shell then runs its `:` and exits by itself.
    const inner = innermost(captured)[0]!;
    // The inner shell forks its `sleep` after it is listed: killed before then, the shell's `sleep` would be orphaned.
    expect(
      await until(
        () => descendants(inner.pid).some((entry) => entry.command === 'sleep 30'),
        5_000,
      ),
    ).toBe(true);
    // The inner shell before its `sleep`: a `sleep` killed first lets the inner shell run its `:` and exit, and the
    // outer shell reap it, before the shell's own kill arrives (ESRCH). An orphaned `sleep 30` ends only by its kill.
    const killed = [inner, ...descendants(inner.pid)];
    for (const entry of killed) process.kill(entry.pid, 'SIGKILL');
    expect(await until(() => stillRunning([...captured, ...killed]).length === 0, 5_000)).toBe(
      true,
    );
    expect(runningCommand(process.pid, command)).toEqual([]);
  });

  it('matches no command line that holds the command anywhere but at its end', async () => {
    const child = spawn('sh', ['-c', `${command}; echo after`]);
    children.push(child);
    expect(await until(() => descendants().some((entry) => entry.pid === child.pid), 5_000)).toBe(
      true,
    );
    expect(runningCommand(process.pid, command).map((entry) => entry.pid)).not.toContain(child.pid);
  });
});

describe('survivors (a process is its pid and start time, whatever it now runs)', () => {
  it('keeps an entry whose pid runs from the same start under another command line', () => {
    const child = sleeper();
    const entry = listProcesses().find((e) => e.pid === child.pid)!;
    const renamed = { ...entry, command: 'zsh -lc sleep 30' };
    const moved = { ...entry, lstart: 'Thu Jan  1 00:00:00 1970' };
    expect(survivors([renamed, moved])).toEqual([renamed]);
  });

  it('keeps none whose pid has exited', async () => {
    const child = spawn('sleep', ['0.1']);
    children.push(child);
    const entry = listProcesses().find((e) => e.pid === child.pid)!;
    await new Promise((resolve) => child.once('exit', resolve));
    expect(survivors([entry])).toEqual([]);
  });
});

describe('until', () => {
  it('answers true once the check holds, and false when it never does within the bound', async () => {
    let calls = 0;
    expect(await until(() => ++calls >= 3, 5_000)).toBe(true);
    expect(calls).toBe(3);
    const started = Date.now();
    expect(await until(() => false, 250)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });

  it('checks once more after the deadline, and answers true when only that check holds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const start = Date.now();
    const checked: number[] = [];
    const held = until(() => {
      checked.push(Date.now() - start);
      return Date.now() - start >= 250;
    }, 250);
    await vi.advanceTimersByTimeAsync(400);
    expect(await held).toBe(true);
    // Polled at 0, 100 and 200 ms; the poll that wakes at 300 ms is past the deadline, so only the last check holds.
    expect(checked).toEqual([0, 100, 200, 300]);
  });
});

describe('with no ps on the PATH', () => {
  it('listProcesses() and appendCaptured() throw a plain error naming procps', () => {
    vi.stubEnv('PATH', dir);
    expect(() => listProcesses()).toThrow(/^ps not found \(install procps\)$/);
    expect(() => appendCaptured(process.pid)).toThrow(/^ps not found \(install procps\)$/);
    expect(readFileSync(file, 'utf8')).toBe('');
  });
});
