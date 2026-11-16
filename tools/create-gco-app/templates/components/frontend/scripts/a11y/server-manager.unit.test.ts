import dns from 'dns';
import { EventEmitter } from 'events';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

/** The `execFile` callback shape the manager passes in. */
type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;

const mockSpawn = vi.fn<(bin: string, argv: string[], options: unknown) => unknown>();
const mockExecFile =
  vi.fn<(bin: string, argv: string[], options: unknown, cb: ExecFileCallback) => unknown>();
const mockReadFile = vi.fn<(path: string, encoding: string) => Promise<string>>();
const mockUnlink = vi.fn<(path: string) => Promise<void>>();

// Both mock factories declare a `default` alongside the named exports. The
// scaffolded project's vitest resolves these builtins through Vite, which
// requires the default export to exist even though the source imports only
// named ones — without it the module fails to load and every test in the file
// errors before it runs.
vi.mock('child_process', () => {
  const spawn = (...args: Parameters<typeof mockSpawn>): unknown => mockSpawn(...args);
  const execFile = (...args: Parameters<typeof mockExecFile>): unknown => mockExecFile(...args);
  return { spawn, execFile, default: { spawn, execFile } };
});

vi.mock('fs/promises', () => {
  const readFile = (...args: Parameters<typeof mockReadFile>): Promise<string> =>
    mockReadFile(...args);
  const unlink = (...args: Parameters<typeof mockUnlink>): Promise<void> => mockUnlink(...args);
  return { readFile, unlink, default: { readFile, unlink } };
});

import { PORTS, PREVIEW_HOST, TIMEOUTS } from './constants.js';
import { ServerManager, portFromServerOutput, requestedPreviewPort } from './server-manager.js';

const PROJECT_ROOT = '/tmp/project';
const ASTRO_BIN = '/tmp/project/node_modules/astro/bin/astro.mjs';
const CHILD_PID = 5150;
const DAEMON_PID = 4242;

/**
 * A stand-in for the `astro preview` child process.
 *
 * `exitCode`/`signalCode` are settable because the real `ChildProcess` exposes
 * them, and the manager reads them to tell a running server from a reaped one.
 */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  pid: number | undefined = CHILD_PID;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /**
   * Sending a signal does not itself settle the process — the real
   * `ChildProcess` leaves `exitCode`/`signalCode` null until it actually dies.
   * A fake that flipped them on `kill()` would make the SIGTERM→SIGKILL
   * escalation look like it targets a reaped pid when it does not.
   */
  kill = vi.fn(() => true);

  /** Emit the start banner a foreground `astro preview` prints. */
  say(port: number): void {
    this.stdout.emit('data', Buffer.from(`\n astro  v7.1.6 ready in 42 ms\n`));
    this.stdout.emit('data', Buffer.from(`┃ Local    http://127.0.0.1:${port}/\n`));
  }

  /** Behave like a foreground process that daemonized and returned. */
  daemonize(code = 0): void {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

let child: FakeChild;

const createManager = (): ServerManager =>
  new ServerManager({ projectRoot: PROJECT_ROOT, astroBin: ASTRO_BIN });

const lockJson = (overrides: Partial<{ pid: number; port: number; url: string }> = {}): string =>
  JSON.stringify({
    pid: DAEMON_PID,
    port: 4321,
    url: 'http://127.0.0.1:4321',
    background: true,
    startedAt: '2026-08-07T00:00:00.000Z',
    ...overrides,
  });

const noLock = (): void => {
  mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
};

/** The argv of the Nth `spawn` call (0-indexed). */
const spawnArgv = (call = 0): string[] => mockSpawn.mock.calls[call]?.[1] ?? [];

/** `stdin.end` of every child the `execFile` mock returned, in call order. */
let execStdinEnds: ReturnType<typeof vi.fn>[] = [];

/**
 * What a real `execFile` returns: a child whose stdin is an open pipe until
 * someone ends it.
 */
const execChild = (): { stdin: { end: ReturnType<typeof vi.fn> } } => {
  const end = vi.fn();
  execStdinEnds.push(end);
  return { stdin: { end } };
};

/** The argv of the Nth `execFile` call (0-indexed). */
const execArgv = (call = 0): string[] => mockExecFile.mock.calls[call]?.[1] ?? [];

/**
 * Make `localhost` resolve, in the resolver's own order, to `addresses` — the
 * order `dns.lookup(host, { all: true, order: 'verbatim' })` returns and
 * `listen()` takes its address from when the server's process kept Node's
 * default. A lookup without `verbatim` order gets the check's own process
 * default instead: `ipv4first` reorders it, as `--dns-result-order=ipv4first`
 * does. Any other name resolves as it really does.
 */
const resolveLocalhostTo = (...addresses: string[]): void => {
  resolveLocalhostIn('verbatim', ...addresses);
};

const resolveLocalhostIn = (
  processOrder: 'verbatim' | 'ipv4first',
  ...addresses: string[]
): void => {
  const lookup = dns.lookup.bind(dns) as (...args: unknown[]) => void;
  vi.spyOn(dns, 'lookup').mockImplementation(
    (hostname: string, options: unknown, callback?: (...args: unknown[]) => void) => {
      if (hostname !== 'localhost' || typeof callback !== 'function') {
        lookup(hostname, options, callback);
        return;
      }
      const { order, verbatim } = (options ?? {}) as { order?: string; verbatim?: boolean };
      const ordered =
        order === 'verbatim' || verbatim === true || processOrder === 'verbatim'
          ? addresses
          : [...addresses].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
      const answers = ordered.map((address) => ({
        address,
        family: address.includes(':') ? 6 : 4,
      }));
      queueMicrotask(() => callback(null, answers));
    },
  );
};

/** `isPortOpen` answering `open` for exactly the given ports. */
const onlyOpenOn =
  (...ports: number[]) =>
  (port: number): Promise<boolean> =>
    Promise.resolve(ports.includes(port));

describe('portFromServerOutput', () => {
  it('reads the port out of Astro’s coloured start banner', () => {
    const banner = `[42m astro [0m v7.1.6 ready\n[2m┃[0m Local    [36mhttp://localhost:4399/[0m\n`;
    expect(portFromServerOutput(banner)).toBe(4399);
  });

  it('accepts 127.0.0.1 as well as localhost', () => {
    expect(portFromServerOutput('serving http://127.0.0.1:5000/')).toBe(5000);
  });

  it('returns null when no local URL has been printed yet', () => {
    expect(portFromServerOutput('astro  v7.1.6 ready in 42 ms')).toBeNull();
  });
});

describe('requestedPreviewPort', () => {
  it('is the default port when PREVIEW_PORT is unset or set but empty', () => {
    expect(requestedPreviewPort({})).toBe(PORTS.DEFAULT);
    expect(requestedPreviewPort({ PREVIEW_PORT: '' })).toBe(PORTS.DEFAULT);
  });

  it('is PREVIEW_PORT when set, and passes a non-number on for the server to refuse', () => {
    expect(requestedPreviewPort({ PREVIEW_PORT: '45678' })).toBe(45678);
    expect(requestedPreviewPort({ PREVIEW_PORT: 'abc' })).toBeNaN();
  });
});

describe('ServerManager', () => {
  let portOpen: MockInstance<(port: number, host?: string) => Promise<boolean>>;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();

    child = new FakeChild();
    mockSpawn.mockImplementation(() => child);
    execStdinEnds = [];
    mockExecFile.mockImplementation((_bin, _argv, _options, cb) => {
      cb(null, '', '');
      return execChild();
    });
    noLock();
    // The default world: the port is FREE until a server is spawned, and open
    // afterwards. `startPreviewServer` probes it before spawning — a port that
    // already answers means Astro will bind elsewhere — so a mock that is
    // simply always-open would model the wrong situation for every test.
    portOpen = vi
      .spyOn(ServerManager.prototype, 'isPortOpen')
      .mockImplementation(() => Promise.resolve(mockSpawn.mock.calls.length > 0));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // macOS's order: a server started by hand without `--host` is on `::1`.
    resolveLocalhostTo('::1', '127.0.0.1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  describe('startPreviewServer — invocation', () => {
    /**
     * The half of the regression that made the port unsettable.
     * `pnpm run preview -- --port <n>` put the flag after a bare `--`, which
     * yargs-parser drops into `_`; `flags.port` was therefore never defined and
     * the server bound 4321 whatever was asked for. Asserting the exact argv is
     * what makes that unrepeatable — a `--` anywhere in it fails here.
     */
    it('passes --port straight to astro, with no `--` separator', async () => {
      await createManager().startPreviewServer(4399);

      expect(spawnArgv()).not.toContain('--');
      expect(spawnArgv()).toEqual([
        ASTRO_BIN,
        'preview',
        '--port',
        '4399',
        '--host',
        '127.0.0.1',
        '--root',
        PROJECT_ROOT,
      ]);
      expect(mockSpawn.mock.calls[0]?.[0]).toBe(process.execPath);
    });

    it('defaults to port 4321', async () => {
      vi.stubEnv('PREVIEW_PORT', undefined);
      await createManager().startPreviewServer();

      expect(spawnArgv()).toContain('4321');
    });

    it('defaults to PREVIEW_PORT when the caller set it', async () => {
      vi.stubEnv('PREVIEW_PORT', '45678');
      await createManager().startPreviewServer();

      expect(spawnArgv()).toContain('45678');
      expect(spawnArgv()).not.toContain('4321');
    });

    it('rejects a port outside the allowed range without spawning anything', async () => {
      await expect(createManager().startPreviewServer(80)).rejects.toThrow(/Invalid preview port/);
      expect(mockSpawn).not.toHaveBeenCalled();
    });
  });

  describe('startPreviewServer — the requested port is already taken', () => {
    /**
     * Astro increments past an occupied port rather than failing (it does not
     * set Vite's `strictPort`). So when something is ALREADY listening on the
     * requested port before the spawn, that port answering proves the squatter
     * is there, not that the server started. Trusting it points axe at the
     * other process: 0 pages scanned, or, on a squatter that serves real HTML,
     * the wrong site scanned.
     */
    it('never falls back to the requested port when another process holds it', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // 4321 answers throughout (the squatter); 4322 is where Astro lands.
      portOpen.mockImplementation(onlyOpenOn(4321, 4322));
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => child.say(4322));
        return child;
      });

      const info = await createManager().startPreviewServer(4321);

      expect(info.port).toBe(4322);
    });

    it('warns up front that the requested port is taken', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      portOpen.mockImplementation(onlyOpenOn(4321, 4322));
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => child.say(4322));
        return child;
      });

      await createManager().startPreviewServer(4321);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('already in use'));
    });

    it('fails rather than guess when the squatter is there and astro reports nothing', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      portOpen.mockImplementation(onlyOpenOn(4321));

      const started = createManager().startPreviewServer(4321);
      const assertion = expect(started).rejects.toThrow(/was already taken/);
      await vi.advanceTimersByTimeAsync(TIMEOUTS.SERVER_READY + 1_000);
      await assertion;
    });
  });

  describe('startPreviewServer — foreground astro (no lock file)', () => {
    it('reports the running child as the server', async () => {
      const info = await createManager().startPreviewServer(4321);

      expect(info).toEqual({
        pid: CHILD_PID,
        port: 4321,
        url: 'http://127.0.0.1:4321',
        owned: true,
      });
    });

    /**
     * Astro takes the port from the listening socket and does not set Vite's
     * `strictPort`, so a busy port is silently incremented. On a version that
     * writes no lock file the printed URL is the only record of where it landed.
     */
    it('takes the bound port from the URL astro printed, not the one requested', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      portOpen.mockImplementation(onlyOpenOn(4322));
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => child.say(4322));
        return child;
      });

      const info = await createManager().startPreviewServer(4321);

      expect(info.port).toBe(4322);
      expect(info.url).toBe('http://127.0.0.1:4322');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('bound port 4322'));
    });

    it('does not warn when the bound port is the requested one', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      await createManager().startPreviewServer(4321);

      expect(warn).not.toHaveBeenCalled();
    });

    it('fails with astro’s stderr and the missing-dist hint when the child dies', async () => {
      portOpen.mockResolvedValue(false);
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => {
          child.stderr.emit('data', Buffer.from('Cannot find dist/'));
          child.exitCode = 1;
          child.emit('exit', 1, null);
        });
        return child;
      });

      const started = createManager().startPreviewServer(4321);
      await expect(started).rejects.toThrow(/Cannot find dist/);
    });

    /**
     * A start that gives up halfway is the likeliest way to strand a daemon —
     * Astro may already have forked one before whatever went wrong. Throwing
     * without tearing that down would hand the next run a server to adopt.
     */
    it('kills the child and stops the daemon it forked when the start fails', async () => {
      vi.useFakeTimers();
      portOpen.mockResolvedValue(false);
      vi.spyOn(process, 'kill').mockReturnValue(true);
      // The lock appears only once astro has been spawned: the daemon is this start's own.
      mockSpawn.mockImplementation(() => {
        mockReadFile.mockResolvedValue(lockJson());
        return child;
      });

      const started = createManager().startPreviewServer(4321);
      const assertion = expect(started).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(TIMEOUTS.SERVER_READY + 1_000);
      await assertion;

      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      expect(execArgv()).toEqual([ASTRO_BIN, 'preview', 'stop', '--root', PROJECT_ROOT]);
    });

    it('fails when the port never opens', async () => {
      vi.useFakeTimers();
      portOpen.mockResolvedValue(false);

      const started = createManager().startPreviewServer(4321);
      const assertion = expect(started).rejects.toThrow(/did not accept connections/);
      await vi.advanceTimersByTimeAsync(TIMEOUTS.SERVER_READY + 1_000);
      await assertion;
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    });
  });

  describe('startPreviewServer — daemonizing astro (7.2+ under an agent)', () => {
    /**
     * THE regression. Astro 7.2 forks a detached daemon when it detects an
     * agentic environment, so the foreground process exits 0 the moment the
     * server is up. A harness that registers `on('exit')` and treats any
     * exit as fatal reports `failed to start (exit code: 0)` against a
     * healthy server.
     */
    it('treats an immediate exit 0 as a successful start, not a failure', async () => {
      // The exit is observed BEFORE the daemon is reachable, so tolerating it
      // has to survive across polls — the ordering that makes this test fail
      // the moment a clean exit is treated as terminal again.
      let serving = false;
      portOpen.mockImplementation(() => Promise.resolve(serving));
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => child.daemonize(0));
        setTimeout(() => {
          mockReadFile.mockResolvedValue(lockJson());
          serving = true;
        }, 10);
        return child;
      });
      vi.spyOn(process, 'kill').mockReturnValue(true);

      const info = await createManager().startPreviewServer(4321);

      expect(info).toEqual({
        pid: DAEMON_PID,
        port: 4321,
        url: 'http://127.0.0.1:4321',
        owned: true,
      });
    });

    it('reports the daemon’s port from the lock file, not the requested one', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      portOpen.mockImplementation(onlyOpenOn(4322));
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => {
          mockReadFile.mockResolvedValue(lockJson({ port: 4322, url: 'http://127.0.0.1:4322' }));
          child.daemonize(0);
        });
        return child;
      });
      vi.spyOn(process, 'kill').mockReturnValue(true);

      const info = await createManager().startPreviewServer(4321);

      expect(info.port).toBe(4322);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('bound port 4322'));
    });

    /** Exit 0 with nothing listening and no lock file is a no-op, not a start. */
    it('fails when the child exits 0 having started nothing', async () => {
      portOpen.mockResolvedValue(false);
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => child.daemonize(0));
        return child;
      });

      await expect(createManager().startPreviewServer(4321)).rejects.toThrow(
        /exited 0 without leaving a running server/,
      );
    });

    it('ignores a lock file whose process is gone', async () => {
      portOpen.mockResolvedValue(false);
      mockReadFile.mockResolvedValue(lockJson());
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('ESRCH');
      });
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => child.daemonize(0));
        return child;
      });

      await expect(createManager().startPreviewServer(4321)).rejects.toThrow(
        /exited 0 without leaving a running server/,
      );
    });

    /**
     * The race: a daemonizing Astro brings the
     * port up and exits in the SAME tick, so whichever is observed first decides
     * the classification. Here the port is already open when the child exits;
     * misread as foreground, the dead child is recorded as the server and a
     * reaped pid is SIGTERMed — leaving the daemon listening.
     *
     * The lock file's pid is the discriminator, so the ordering cannot matter.
     */
    it('identifies the daemon even when the port opens before the child is reaped', async () => {
      // Lock and port both appear with the spawn (the default world opens the
      // port then): a lock already live beforehand would be someone else's.
      mockSpawn.mockImplementation(() => {
        mockReadFile.mockResolvedValue(lockJson());
        return child;
      });
      vi.spyOn(process, 'kill').mockReturnValue(true);
      // The child is still un-reaped: `exitCode`/`signalCode` are null and no
      // `exit` event has fired, yet the daemon is already serving.

      const info = await createManager().startPreviewServer(4321);

      expect(info.pid).toBe(DAEMON_PID);
      expect(info.pid).not.toBe(CHILD_PID);
      // …and the stray foreground process is not left running.
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    });

    /**
     * Astro 7.2 in a NON-agent environment (plain CI) writes a lock file from
     * the foreground process itself, so `lock.pid === child.pid`. That is a
     * process this script owns and must signal — running `astro preview stop`
     * against it would be the wrong handle.
     */
    it('treats a lock file naming the child itself as a foreground server', async () => {
      mockReadFile.mockResolvedValue(lockJson({ pid: CHILD_PID }));
      vi.spyOn(process, 'kill').mockReturnValue(true);

      const manager = createManager();
      const info = await manager.startPreviewServer(4321);
      expect(info.pid).toBe(CHILD_PID);

      portOpen.mockResolvedValue(false);
      await manager.cleanup();
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(mockExecFile).not.toHaveBeenCalled();
    });

    /**
     * Something is listening, the child is gone, and no daemon is recorded:
     * whatever answers on that port is not this run's server. Scanning it is
     * how a check passes against another directory's `dist/`.
     */
    it('refuses a listening port it cannot attribute to a process it manages', async () => {
      // Astro printed a URL, something is serving there — but the child is gone
      // and no daemon is recorded, so nothing ties that server to this run.
      portOpen.mockImplementation(onlyOpenOn(4322));
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => {
          child.say(4322);
          child.exitCode = 0;
        });
        return child;
      });

      await expect(createManager().startPreviewServer(4321)).rejects.toThrow(
        /server of unknown provenance/,
      );
    });
  });

  describe('checkExistingServer', () => {
    it('adopts a live server recorded in this project’s lock file', async () => {
      mockReadFile.mockResolvedValue(lockJson());
      portOpen.mockResolvedValue(true);
      vi.spyOn(process, 'kill').mockReturnValue(true);

      const info = await createManager().checkExistingServer();

      expect(info).toEqual({
        pid: DAEMON_PID,
        port: 4321,
        url: 'http://127.0.0.1:4321',
        owned: false,
      });
      expect(mockReadFile).toHaveBeenCalledWith('/tmp/project/.astro/preview.json', 'utf8');
    });

    it('returns null when there is no lock file', async () => {
      expect(await createManager().checkExistingServer()).toBeNull();
    });

    it('returns null when the recorded process is gone', async () => {
      mockReadFile.mockResolvedValue(lockJson());
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('ESRCH');
      });

      expect(await createManager().checkExistingServer()).toBeNull();
    });

    /**
     * A foreign process holding 4321 is not this project's preview server.
     * Adopting one is how a check ends up asserting against another directory's
     * `dist/` and passing on content it never rebuilt.
     */
    it('never adopts a server on the strength of the port alone', async () => {
      portOpen.mockResolvedValue(true);

      expect(await createManager().checkExistingServer()).toBeNull();
    });

    it('returns null when the lock is live but nothing is listening', async () => {
      mockReadFile.mockResolvedValue(lockJson());
      vi.spyOn(process, 'kill').mockReturnValue(true);
      portOpen.mockResolvedValue(false);

      expect(await createManager().checkExistingServer()).toBeNull();
    });
  });

  /**
   * A preview server the developer started by hand, without `--host`, binds
   * wherever its `localhost` resolved — `[::1]:4321` on macOS — and records
   * `http://localhost:4321` in the lock. 127.0.0.1 does not answer it.
   * The check must adopt it or leave it alone; it must never stop it.
   */
  describe('a server someone else started on ::1', () => {
    const answersOnIpv6Only = (port: number, host?: string): Promise<boolean> =>
      Promise.resolve(port === 4321 && host === '::1');

    let kill: MockInstance<typeof process.kill>;

    /** Any signal other than the signal-0 liveness probe sent to the developer's server. */
    const stopSignals = (): unknown[][] =>
      kill.mock.calls.filter(([pid, signal]) => pid === DAEMON_PID && signal !== 0);

    beforeEach(() => {
      mockReadFile.mockResolvedValue(lockJson({ url: 'http://localhost:4321' }));
      kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      portOpen.mockImplementation(answersOnIpv6Only);
    });

    it('is adopted at the URL its lock records, and left running', async () => {
      const manager = createManager();

      const info = await manager.checkExistingServer();
      await manager.cleanup();

      expect(info).toEqual({
        pid: DAEMON_PID,
        port: 4321,
        url: 'http://localhost:4321',
        owned: false,
      });
      expect(mockSpawn).not.toHaveBeenCalled();
      expect(mockExecFile).not.toHaveBeenCalled();
      expect(stopSignals()).toEqual([]);
    });

    /**
     * Two projects, one port. Project A's server was started by hand without
     * `--host`, so it bound where `localhost` resolved first — `::1` — and its
     * lock says `http://localhost:4321`. Project B's check then bound
     * 127.0.0.1:4321, which no longer collides with it. A's check must reach
     * A's own server, not B's: scanning B's is a pass against another
     * directory's `dist/`.
     */
    it('is adopted at its own address while another project serves 127.0.0.1', async () => {
      const servers: Record<string, string> = {
        '::1': `project A (pid ${DAEMON_PID}, the lock owner)`,
        '127.0.0.1': 'project B (pid 7777, its own a11y check)',
      };
      // `isPortOpen` without a host probes PREVIEW_HOST, as the real one does.
      portOpen.mockImplementation((port, host = PREVIEW_HOST) =>
        Promise.resolve(port === 4321 && host in servers),
      );

      const info = await createManager().checkExistingServer();

      expect(info).toEqual({
        pid: DAEMON_PID,
        port: 4321,
        url: 'http://localhost:4321',
        owned: false,
      });
    });

    /**
     * Where `localhost` resolves to 127.0.0.1 first, that is where `listen()`
     * bound, and a server on `::1` is someone else's.
     */
    it('is probed in the order `localhost` resolves on the machine', async () => {
      resolveLocalhostTo('127.0.0.1', '::1');
      portOpen.mockImplementation((port, host = PREVIEW_HOST) =>
        Promise.resolve(port === 4321 && (host === '127.0.0.1' || host === '::1')),
      );

      const info = await createManager().checkExistingServer();

      expect(info?.url).toBe('http://127.0.0.1:4321');
    });

    /**
     * Vite records `localhost` only when its process resolves it in the
     * resolver's own order; under any other order it records the address
     * literal (`resolveHostname` in vite 8.2.1). So `localhost` in a lock means
     * the resolver's order, whatever order the check's own process was started
     * with.
     */
    it('is probed in the resolver order when the check runs with ipv4first', async () => {
      resolveLocalhostIn('ipv4first', '::1', '127.0.0.1');
      portOpen.mockImplementation((port, host = PREVIEW_HOST) =>
        Promise.resolve(port === 4321 && (host === '127.0.0.1' || host === '::1')),
      );

      const info = await createManager().checkExistingServer();

      expect(info?.url).toBe('http://localhost:4321');
    });

    /**
     * `astro preview --host ::1` records `http://[::1]:4321`. That server is
     * live and this project's, so it is adopted — at `localhost`, the name
     * `url-validator.ts` lets the check scan — rather than ignored, which would
     * leave the start that follows to be refused by Astro.
     */
    it('is adopted at localhost when its lock names [::1]', async () => {
      mockReadFile.mockResolvedValue(lockJson({ url: 'http://[::1]:4321' }));

      const info = await createManager().checkExistingServer();

      expect(info).toEqual({
        pid: DAEMON_PID,
        port: 4321,
        url: 'http://localhost:4321',
        owned: false,
      });
    });

    /**
     * Astro 7.2+ under an agent runs `background()`: it sees the live lock,
     * prints where that server is and exits 0 (`cli/server.js` in 7.3.3). The
     * start then has no server of its own — and its teardown must not take the
     * one the lock names for its daemon.
     */
    it('is not stopped by a daemonizing start that reports it and exits 0', async () => {
      portOpen.mockResolvedValue(false);
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => {
          child.stdout.emit(
            'data',
            Buffer.from(
              `Preview server already running at http://localhost:4321 (pid ${DAEMON_PID})\n`,
            ),
          );
          child.daemonize(0);
        });
        return child;
      });

      await expect(createManager().startPreviewServer(4321)).rejects.toThrow(
        /exited 0 without leaving a running server/,
      );

      expect(mockExecFile).not.toHaveBeenCalled();
      expect(stopSignals()).toEqual([]);
    });

    /**
     * Astro refuses to start beside a live lock and exits 1. The failed start
     * then tears down what it left behind — which must not include the server
     * the refusal was about.
     */
    it('is not stopped by a start that Astro refuses', async () => {
      portOpen.mockResolvedValue(false);
      mockSpawn.mockImplementation(() => {
        queueMicrotask(() => {
          child.stderr.emit(
            'data',
            Buffer.from('Another astro preview server is already running.'),
          );
          child.exitCode = 1;
          child.emit('exit', 1, null);
        });
        return child;
      });

      await expect(createManager().startPreviewServer(4321)).rejects.toThrow(/already running/);

      expect(mockExecFile).not.toHaveBeenCalled();
      expect(stopSignals()).toEqual([]);
    });
  });

  describe('cleanup', () => {
    it('does nothing when no server was ever started', async () => {
      await createManager().cleanup();

      expect(mockSpawn).not.toHaveBeenCalled();
      expect(mockExecFile).not.toHaveBeenCalled();
    });

    it('leaves a pre-existing server alone', async () => {
      mockReadFile.mockResolvedValue(lockJson());
      vi.spyOn(process, 'kill').mockReturnValue(true);
      const manager = createManager();
      await manager.checkExistingServer();

      await manager.cleanup();

      expect(mockExecFile).not.toHaveBeenCalled();
    });

    describe('foreground server', () => {
      it('signals the child it owns', async () => {
        const manager = createManager();
        await manager.startPreviewServer(4321);
        portOpen.mockResolvedValue(false);

        await manager.cleanup();

        expect(child.kill).toHaveBeenCalledWith('SIGTERM');
        expect(mockExecFile).not.toHaveBeenCalled();
      });

      /**
       * The no-leak guarantee. A SIGTERM that returns is not the same as the
       * port being free — anything still answering there outlives the check and
       * the next run scans it instead of its own build.
       */
      it('escalates to SIGKILL when the port survives SIGTERM', async () => {
        const manager = createManager();
        await manager.startPreviewServer(4321);
        vi.useFakeTimers();

        const cleaned = manager.cleanup();
        await vi.advanceTimersByTimeAsync(2 * TIMEOUTS.SERVER_RELEASE + 2_000);
        await cleaned;

        expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      });

      it('does not escalate when the port is released', async () => {
        const manager = createManager();
        await manager.startPreviewServer(4321);
        portOpen.mockResolvedValue(false);

        await manager.cleanup();

        expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');
      });

      /**
       * A signal-killed server cannot remove its own lock file — only
       * `astro preview stop` does that. Leaving one behind makes
       * `astro preview status` report a server this check already shut down.
       */
      it('discards the lock file the killed server could not remove', async () => {
        mockReadFile.mockResolvedValue(lockJson({ pid: CHILD_PID }));
        vi.spyOn(process, 'kill').mockReturnValue(true);
        const manager = createManager();
        await manager.startPreviewServer(4321);

        portOpen.mockResolvedValue(false);
        vi.spyOn(process, 'kill').mockImplementation(() => {
          throw new Error('ESRCH'); // the server is gone now
        });
        await manager.cleanup();

        expect(mockUnlink).toHaveBeenCalledWith('/tmp/project/.astro/preview.json');
      });

      it('leaves a lock file whose process is still alive', async () => {
        mockReadFile.mockResolvedValue(lockJson({ pid: CHILD_PID }));
        vi.spyOn(process, 'kill').mockReturnValue(true);
        const manager = createManager();
        await manager.startPreviewServer(4321);

        portOpen.mockResolvedValue(false);
        await manager.cleanup();

        expect(mockUnlink).not.toHaveBeenCalled();
      });

      it('is idempotent — a second cleanup signals nothing more', async () => {
        const manager = createManager();
        await manager.startPreviewServer(4321);
        portOpen.mockResolvedValue(false);

        await manager.cleanup();
        const callsAfterFirst = child.kill.mock.calls.length;
        await manager.cleanup();

        expect(child.kill.mock.calls.length).toBe(callsAfterFirst);
      });
    });

    describe('daemonized server', () => {
      const startDaemonized = async (): Promise<ServerManager> => {
        let openPorts = false;
        portOpen.mockImplementation(() => Promise.resolve(openPorts));
        mockSpawn.mockImplementation(() => {
          queueMicrotask(() => {
            mockReadFile.mockResolvedValue(lockJson());
            openPorts = true;
            child.daemonize(0);
          });
          return child;
        });
        vi.spyOn(process, 'kill').mockReturnValue(true);

        const manager = createManager();
        await manager.startPreviewServer(4321);
        openPorts = false;
        return manager;
      };

      /**
       * A daemon is not this process's child, so signalling the handle would
       * reach nothing. `astro preview stop` is the only thing that can end it —
       * the previous harness sent SIGTERM to a `pnpm` wrapper and then ran
       * `pkill -f "astro preview"`, which never matched `node …/astro.mjs
       * preview`, so every run leaked a listener.
       */
      it('stops the daemon with `astro preview stop`', async () => {
        const manager = await startDaemonized();

        await manager.cleanup();

        expect(execArgv()).toEqual([ASTRO_BIN, 'preview', 'stop', '--root', PROJECT_ROOT]);
        expect(child.kill).not.toHaveBeenCalled();
      });

      /**
       * `execFile` opens stdin as a pipe and ignores a `stdio` option. Left
       * open, an `astro preview stop` that stops at a prompt waits out
       * SERVER_STOP_COMMAND and reports only that timeout (gco-devkit#1272).
       */
      it('ends the stdin of `astro preview stop`, so a prompt sees EOF', async () => {
        const manager = await startDaemonized();

        await manager.cleanup();

        expect(execArgv()).toEqual([ASTRO_BIN, 'preview', 'stop', '--root', PROJECT_ROOT]);
        expect(execStdinEnds).toHaveLength(1);
        expect(execStdinEnds[0]).toHaveBeenCalledTimes(1);
      });

      it('force-kills the recorded daemon pid when the port survives stop', async () => {
        const manager = await startDaemonized();
        portOpen.mockResolvedValue(true);
        const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
        vi.useFakeTimers();

        const cleaned = manager.cleanup();
        await vi.advanceTimersByTimeAsync(2 * TIMEOUTS.SERVER_RELEASE + 2_000);
        await cleaned;

        expect(kill).toHaveBeenCalledWith(DAEMON_PID, 'SIGKILL');
      });

      it('does not throw when `astro preview stop` fails', async () => {
        const manager = await startDaemonized();
        mockExecFile.mockImplementation((_bin, _argv, _options, cb) => {
          cb(new Error('stop exploded'), '', '');
          return execChild();
        });

        await expect(manager.cleanup()).resolves.toBeUndefined();
      });
    });
  });
});
