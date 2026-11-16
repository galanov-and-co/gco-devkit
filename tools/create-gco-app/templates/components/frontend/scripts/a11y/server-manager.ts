/**
 * Lifecycle of the `astro preview` server the accessibility check runs against.
 *
 * ## Astro does not always keep `preview` in the foreground
 *
 * From 7.2.0, `dist/cli/preview/index.js` computes
 * `agentDetected = !process.env.ASTRO_PREVIEW_BACKGROUND && isRunByAgent()`
 * (`am-i-vibing` — Claude Code, Cursor, Codex, …). When that is true it forks a
 * detached daemon, records it in `.astro/preview.json`, and the foreground
 * process **exits 0 immediately**. Older 7.x has none of this: `astro preview`
 * runs in the foreground and never exits on its own.
 *
 * Both are live. A project held back by a release-age gate can resolve 7.1.x
 * and roll onto 7.2.x without anyone editing this file, and even on
 * 7.2.x the branch taken depends on who runs the command — an agent-driven run
 * daemonizes where the same command in CI does not.
 *
 * So this makes no assumption about which branch Astro took. It starts the
 * server, then **observes** what happened:
 *
 *  - the child exits non-zero          → a real startup failure
 *  - the child exits 0                 → it daemonized; the lock file names the
 *                                        daemon, and `astro preview stop` ends it
 *  - the port opens, child still alive → foreground; this process owns it
 *
 * A harness that registers `server.on('exit', …)` and treats any exit as a
 * startup failure reports `Astro preview server failed to start (exit code: 0)`
 * on every agent-driven run, against a server that started perfectly well —
 * and then leaves it running.
 *
 * ## Why the port is read back rather than assumed
 *
 * Astro takes the preview port from the listening socket and does not set
 * Vite's `strictPort`, so a port already in use is silently incremented. On top
 * of that, the invocation `pnpm run preview -- --port <n>` cannot set the port
 * at all: everything after a bare `--` lands in yargs-parser's `_`, so
 * `flags.port` is never defined and the server always binds 4321 whatever is
 * asked for. Hence: invoke Astro's binary directly with no `--` separator, and
 * take the bound port from the lock file or, on versions that write none, from
 * the URL the server prints.
 */
import type { ChildProcess } from 'child_process';
import { execFile, spawn } from 'child_process';
import dns from 'dns';
import * as fs from 'fs/promises';
import { createRequire } from 'module';
import * as net from 'net';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

import { PORTS, PREVIEW_HOST, TIMEOUTS, DELAYS, FILES, LIMITS, VALIDATION } from './constants.js';

export interface ServerInfo {
  pid: number;
  port: number;
  url: string;
  /**
   * `true` when this script started the server and is therefore responsible for
   * stopping it. A server already running for this project when the check began
   * is left alone.
   */
  owned: boolean;
}

export interface ServerManagerOptions {
  /**
   * Project root handed to `astro --root`. Defaults to the frontend directory
   * (this file lives at `<frontend>/scripts/a11y/`), which is also where Astro
   * writes `.astro/preview.json`. Passing it explicitly rather than relying on
   * the working directory keeps the lock file this script reads and the one
   * Astro writes at the same path.
   */
  projectRoot?: string;
  /** Absolute path of Astro's CLI entry. Defaults to resolving it from `projectRoot`. */
  astroBin?: string;
}

/** How a running server has to be stopped. */
type StopStrategy = 'astro-stop' | 'signal';

/** The subset of Astro's preview lock file this script relies on. */
interface PreviewLock {
  pid: number;
  port: number;
  url: string;
}

type Startup =
  | { kind: 'listening'; port: number }
  | { kind: 'exited'; code: number | null; signal: NodeJS.Signals | null }
  | { kind: 'timeout' };

function isPreviewLock(value: unknown): value is PreviewLock {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const lock = value as Record<string, unknown>;
  return (
    typeof lock['pid'] === 'number' &&
    typeof lock['port'] === 'number' &&
    typeof lock['url'] === 'string'
  );
}

/**
 * The port from the first local URL Astro printed, or `null`.
 *
 * The fallback for versions that write no lock file. Astro's start banner is
 * `┃ Local    http://<host>:<port>/<base>`, wrapped in SGR colour codes —
 * hence matching the URL itself rather than the label around it. The host is
 * {@link PREVIEW_HOST} for a server this script starts, `localhost` for one
 * started without `--host`.
 */
export function portFromServerOutput(output: string): number | null {
  const match = /https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(output);
  if (!match?.[1]) {
    return null;
  }
  const port = Number.parseInt(match[1], 10);
  return Number.isInteger(port) ? port : null;
}

/**
 * The port to ask Astro for when the caller names none: `PREVIEW_PORT` when
 * set, else {@link PORTS.DEFAULT}. The variable `playwright.vrt.config.ts` reads,
 * with the same set-but-empty fallback (`Number('')` is 0). A value that is not
 * a port is returned as is, so `startPreviewServer` refuses it by name.
 */
export function requestedPreviewPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['PREVIEW_PORT'];
  return raw === undefined || raw === '' ? PORTS.DEFAULT : Number(raw);
}

/** Keep only the last {@link LIMITS.CAPTURED_OUTPUT} characters of captured output. */
function tail(output: string): string {
  return output.length > LIMITS.CAPTURED_OUTPUT
    ? output.slice(output.length - LIMITS.CAPTURED_OUTPUT)
    : output;
}

export class ServerManager {
  private serverInfo: ServerInfo | null = null;
  private stopStrategy: StopStrategy | null = null;
  private child: ChildProcess | null = null;
  private readonly projectRoot: string;
  private readonly astroBinOverride: string | undefined;
  private astroBinCache: string | null = null;
  /** Pid of a live lock that predates the current start, which this script must never stop. */
  private foreignLockPid: number | null = null;

  constructor(options: ServerManagerOptions = {}) {
    this.projectRoot =
      options.projectRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    this.astroBinOverride = options.astroBin;
  }

  /**
   * Whether `host` accepts a TCP connection on `port`.
   *
   * `host` defaults to {@link PREVIEW_HOST}, the address a server this script
   * starts is bound to. Pass an IP literal rather than a name: Node resolves a
   * name for `connect()` with `AI_ADDRCONFIG`, which can leave out the address
   * the server is listening on.
   */
  async isPortOpen(port: number, host: string = PREVIEW_HOST): Promise<boolean> {
    if (!Number.isInteger(port) || port < VALIDATION.PORT_MIN || port > VALIDATION.PORT_MAX) {
      return false;
    }

    return new Promise<boolean>((_resolve) => {
      const socket = new net.Socket();

      socket.setTimeout(TIMEOUTS.PORT_CHECK);
      socket.on('connect', () => {
        socket.destroy();
        _resolve(true);
      });

      socket.on('timeout', () => {
        socket.destroy();
        _resolve(false);
      });

      socket.on('error', () => {
        _resolve(false);
      });

      socket.connect(port, host);
    });
  }

  /**
   * A preview server already running **for this project**, or `null`.
   *
   * Scoped to this project's own lock file, never to "something answers on
   * 4321". An unrelated process holding the port is not our server, and
   * adopting one is how a check ends up asserting against another directory's
   * `dist/` — the false-positive that made this dimension order-dependent.
   *
   * Astro versions that write no lock file have no pre-existing server this can
   * recognise, so the check starts its own.
   *
   * The lock's server is probed where it listens, never first on
   * {@link PREVIEW_HOST}. One started by hand without `--host` bound wherever
   * its `localhost` resolved first — `::1` on macOS — and another project's
   * check may hold 127.0.0.1 on the same port, since the two binds no longer
   * collide. So the addresses come from {@link lockAddresses}: the lock URL's
   * host resolved as the server's `listen()` resolved it, in that order,
   * whatever order this process resolves in by default. The first that
   * answers is adopted, at {@link originOf} it. Only when none answers is the
   * lock treated as stale. A start that follows never stops the server this
   * lock names; see {@link abortStart}.
   */
  async checkExistingServer(): Promise<ServerInfo | null> {
    const lock = await this.readLock();
    if (!lock || !this.isProcessAlive(lock.pid)) {
      return null;
    }

    let url: string | null = null;
    for (const address of await lockAddresses(lock.url)) {
      if (await this.isPortOpen(lock.port, address)) {
        url = originOf(address, lock.port);
        break;
      }
    }
    if (url === null) {
      console.debug(
        `Preview lock file names ${lock.url}, but nothing answers on port ${lock.port}; ignoring it`,
      );
      return null;
    }

    console.log(`Preview server already running for this project at ${url}`);
    this.serverInfo = { pid: lock.pid, port: lock.port, url, owned: false };
    return this.serverInfo;
  }

  /**
   * Start a preview server and return where it actually bound.
   *
   * @param requestedPort - port to ask Astro for; {@link requestedPreviewPort}
   *   by default. Honoured unless it is taken, in which case the port actually
   *   bound is reported (and logged) instead.
   */
  async startPreviewServer(requestedPort: number = requestedPreviewPort()): Promise<ServerInfo> {
    if (
      !Number.isInteger(requestedPort) ||
      requestedPort < VALIDATION.PORT_MIN ||
      requestedPort > VALIDATION.PORT_MAX
    ) {
      throw new Error(
        `Invalid preview port ${requestedPort}: expected an integer between ` +
          `${VALIDATION.PORT_MIN} and ${VALIDATION.PORT_MAX}.`,
      );
    }

    console.log(`Starting preview server on port ${requestedPort}...`);

    /**
     * Whether the requested port can stand in for the bound one.
     *
     * Only when nothing is on it already. Astro increments past an occupied
     * port (it does not set Vite's `strictPort`), so if something answers there
     * before the server has even started, "the port is open" proves nothing
     * about the server — it proves the squatter is still there. Assuming the
     * requested port in that state is how a check ends up running axe against
     * whatever else is listening.
     */
    const portIsFree = !(await this.isPortOpen(requestedPort));

    // A live lock already on disk names a server this start did not create —
    // one `checkExistingServer` could not reach. If its pid is an astro
    // process, Astro refuses beside it: in the foreground it exits 1, and when
    // it daemonizes it reports that server and exits 0. If the pid is anything
    // else, Astro replaces the lock with its own. Either way the pid recorded
    // here is never this start's daemon, so nothing below adopts or stops it.
    const before = await this.readLock();
    this.foreignLockPid = before && this.isProcessAlive(before.pid) ? before.pid : null;
    if (!portIsFree) {
      console.warn(
        `Port ${requestedPort} is already in use by another process; Astro will ` +
          `pick a different one and the check will follow it there.`,
      );
    }

    // No `--` separator, and Astro's own binary rather than `pnpm run preview`:
    // the package-manager hop needs the separator to forward flags, and the
    // separator is exactly what stops `--port` from reaching Astro. `--host`
    // pins the address the probe connects to; left to `localhost`, the server
    // and the probe can resolve it to different loopbacks.
    const child = spawn(
      process.execPath,
      [
        this.astroBin,
        'preview',
        '--port',
        String(requestedPort),
        '--host',
        PREVIEW_HOST,
        '--root',
        this.projectRoot,
      ],
      { cwd: this.projectRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    this.child = child;

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => {
      const chunk = data.toString();
      stdout = tail(stdout + chunk);
      if (process.env['DEBUG']) {
        console.debug('[astro preview]:', chunk.trim());
      }
    });
    child.stderr?.on('data', (data: Buffer) => {
      const chunk = data.toString();
      stderr = tail(stderr + chunk);
      console.error('[astro preview error]:', chunk.trim());
    });

    const spawnFailure = new Promise<never>((_resolve, reject) => {
      child.once('error', (error: Error) => {
        reject(new Error(`Failed to start server: ${error.message}`));
      });
    });

    // Every failure below tears down whatever the spawn managed to leave behind
    // before it propagates. A start that gives up halfway is the one case most
    // likely to strand a daemon, and a stranded daemon is what the next run
    // would silently scan.
    let info: { pid: number; port: number; url: string };
    try {
      const startup = await Promise.race([
        this.observeStartup(child, portIsFree ? requestedPort : null, () => stdout),
        spawnFailure,
      ]);

      if (startup.kind === 'timeout') {
        throw new Error(
          `Preview server did not accept connections within ${TIMEOUTS.SERVER_READY / 1000}s.` +
            (portIsFree
              ? ''
              : ` Port ${requestedPort} was already taken, so Astro bound elsewhere ` +
                `and never reported where.`) +
            (stderr.trim() ? `\n\nServer Error Output:\n${stderr.trim()}` : ''),
        );
      }

      if (startup.kind === 'exited') {
        throw new Error(startupFailure(startup, stdout, stderr));
      }

      info = await this.identifyServer(child, startup.port);
    } catch (error) {
      await this.abortStart(child);
      throw error;
    }

    if (info.port !== requestedPort) {
      console.warn(
        `Preview server bound port ${info.port}, not the requested ${requestedPort} ` +
          `— port ${requestedPort} is held by another process. Accessibility ` +
          `checks will run against ${info.url}.`,
      );
    }

    this.serverInfo = { ...info, owned: true };
    console.log(`Preview server started at ${info.url} (pid ${info.pid})`);
    return this.serverInfo;
  }

  /**
   * Stop the server this script started, and verify the port was released.
   *
   * A server adopted from {@link checkExistingServer} is left running: this
   * script did not start it and must not take it away from whoever did.
   */
  async cleanup(): Promise<void> {
    const info = this.serverInfo;
    const strategy = this.stopStrategy;
    const child = this.child;
    this.serverInfo = null;
    this.stopStrategy = null;
    this.child = null;

    if (!info) {
      return;
    }

    if (!info.owned) {
      console.log('Leaving the pre-existing preview server running');
      return;
    }

    console.log(`Stopping preview server (pid ${info.pid})...`);

    if (strategy === 'astro-stop') {
      try {
        await this.runAstro(['stop'], TIMEOUTS.SERVER_STOP_COMMAND);
      } catch (error) {
        console.warn(
          'astro preview stop failed:',
          error instanceof Error ? error.message : String(error),
        );
      }
    } else {
      this.signal(child, info.pid, 'SIGTERM');
    }

    if (await this.waitForPortClosed(info.port)) {
      await this.discardDeadLock();
      return;
    }

    // A stop reporting success is not the same as the port being free. Anything
    // still answering there outlives this check, and the next run would scan it
    // instead of its own build.
    console.warn(
      `Port ${info.port} is still accepting connections; force-killing pid ${info.pid}.`,
    );
    this.signal(child, info.pid, 'SIGKILL');

    if (!(await this.waitForPortClosed(info.port))) {
      console.warn(`Port ${info.port} is STILL in use after SIGKILL — another process may own it.`);
    }
    await this.discardDeadLock();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Astro's CLI entry, resolved through this project's own dependency tree. */
  private get astroBin(): string {
    if (this.astroBinOverride) {
      return this.astroBinOverride;
    }
    if (this.astroBinCache) {
      return this.astroBinCache;
    }

    const require_ = createRequire(join(this.projectRoot, 'package.json'));
    let packageJson: string;
    try {
      packageJson = require_.resolve('astro/package.json');
    } catch {
      throw new Error(
        `Could not resolve \`astro\` from ${this.projectRoot}. Run \`pnpm install\` ` +
          `in the frontend before running the accessibility check.`,
      );
    }

    this.astroBinCache = resolve(dirname(packageJson), 'bin', 'astro.mjs');
    return this.astroBinCache;
  }

  /**
   * Wait until a preview server accepts connections, the child dies without
   * one, or the readiness deadline passes.
   *
   * The port polled is re-derived every tick because it is not known up front:
   * on a version that writes a lock file it is whatever Astro recorded, on one
   * that does not it is whatever URL the server printed, and only failing both
   * is it `fallbackPort`.
   *
   * A clean exit is deliberately NOT treated as the end of the wait. A
   * daemonizing Astro exits 0 the moment it has forked its daemon, so the
   * foreground process being gone says nothing about whether a server exists —
   * only the port does. Failing here on exit 0 is precisely the bug this file
   * was rewritten to remove. A NON-zero exit is a real failure and ends the
   * wait immediately.
   *
   * @param fallbackPort - the requested port, or `null` when something else was
   *   already listening on it and it therefore proves nothing.
   */
  private async observeStartup(
    child: ChildProcess,
    fallbackPort: number | null,
    getOutput: () => string,
  ): Promise<Startup> {
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    child.once('exit', (code, signal) => {
      exit = { code, signal };
    });

    const settled = (): { code: number | null; signal: NodeJS.Signals | null } | null =>
      exit ??
      (child.exitCode !== null || child.signalCode !== null
        ? { code: child.exitCode, signal: child.signalCode }
        : null);

    const deadline = Date.now() + TIMEOUTS.SERVER_READY;
    let cleanExitAt: number | null = null;

    do {
      const gone = settled();
      if (gone && (gone.code !== 0 || gone.signal !== null)) {
        return { kind: 'exited', code: gone.code, signal: gone.signal };
      }
      if (gone) {
        // Clean exit: give the daemon it may have forked a moment to come up,
        // then call it a no-op rather than waiting out the full deadline.
        cleanExitAt ??= Date.now();
        if (Date.now() - cleanExitAt > TIMEOUTS.DAEMON_GRACE) {
          return { kind: 'exited', code: 0, signal: null };
        }
      }

      const port =
        (await this.livePortFromLock()) ?? portFromServerOutput(getOutput()) ?? fallbackPort;
      if (port !== null && (await this.isPortOpen(port))) {
        return { kind: 'listening', port };
      }

      await this.sleep(DELAYS.PORT_CHECK_INTERVAL);
    } while (Date.now() < deadline);

    return { kind: 'timeout' };
  }

  /** The port from a lock file describing a live server for this project. */
  private async livePortFromLock(): Promise<number | null> {
    const lock = await this.ownLock();
    return lock ? lock.port : null;
  }

  /** The lock file when it names a live process this start created, else `null`. */
  private async ownLock(): Promise<PreviewLock | null> {
    const lock = await this.readLock();
    return lock && this.isProcessAlive(lock.pid) && lock.pid !== this.foreignLockPid ? lock : null;
  }

  /**
   * Decide what is actually serving, and how it will have to be stopped.
   *
   * The discriminator is the lock file's pid, never the timing of the child's
   * exit. Astro writes the lock from whichever process ends up owning the
   * server: in the foreground that is the child itself, and when it daemonizes
   * it is the forked daemon — so `lock.pid !== child.pid` means, unambiguously,
   * that the server is a detached process which no signal to this child could
   * ever reach.
   *
   * Racing the exit event instead is not a theoretical problem: a daemonizing
   * Astro brings the port up and exits in the same tick, and reading the port
   * first classified the run as foreground, recorded the already-dead child as
   * the server, and SIGTERMed a reaped pid — leaving the daemon listening.
   */
  private async identifyServer(
    child: ChildProcess,
    listeningPort: number,
  ): Promise<{ pid: number; port: number; url: string }> {
    const lock = await this.ownLock();
    const childPid = child.pid ?? -1;
    const childRunning = child.exitCode === null && child.signalCode === null;

    if (lock && lock.pid !== childPid) {
      // A detached daemon owns the server. Astro's own `stop` is the only
      // handle on it.
      if (childRunning) {
        child.kill('SIGTERM');
      }
      this.child = null;
      this.stopStrategy = 'astro-stop';
      // The port that satisfied the readiness poll is not necessarily the one
      // the daemon recorded — the poll can be satisfied by the printed URL
      // before the lock file lands. Confirm the port actually being reported.
      await this.waitForPortOpen(lock.port);
      return { pid: lock.pid, port: lock.port, url: lock.url };
    }

    if (!childRunning) {
      this.child = null;
      throw new Error(
        `\`astro preview\` exited without leaving a server this check can manage: ` +
          `something is listening on port ${listeningPort}, but no live daemon is ` +
          `recorded at ${join(this.projectRoot, FILES.PREVIEW_LOCK)}. Refusing to ` +
          `scan a server of unknown provenance.`,
      );
    }

    this.stopStrategy = 'signal';
    const port = lock?.pid === childPid ? lock.port : listeningPort;
    return { pid: childPid, port, url: `http://${PREVIEW_HOST}:${port}` };
  }

  private runAstro(args: string[], timeout: number): Promise<void> {
    const argv = [this.astroBin, 'preview', ...args, '--root', this.projectRoot];

    return new Promise<void>((_resolve, reject) => {
      const child = execFile(
        process.execPath,
        argv,
        { cwd: this.projectRoot, timeout },
        (error, _out, stderr) => {
          if (error) {
            reject(
              new Error(
                `\`astro preview ${args.join(' ')}\` failed: ${error.message}` +
                  (stderr.trim() ? `\n${stderr.trim()}` : ''),
              ),
            );
            return;
          }
          _resolve();
        },
      );
      // `execFile` opens stdin as a pipe and ignores a `stdio` option. End it, so
      // an astro that stops at a prompt sees EOF and fails with its own message
      // instead of waiting out `timeout` (gco-devkit#1272).
      child.stdin?.end();
    });
  }

  /**
   * Best-effort teardown for a start that failed partway.
   *
   * Kills the foreground child if it is still up, and — because it may already
   * have forked a daemon this run never got as far as adopting — stops the
   * daemon recorded for this project, but only one this start created. A lock
   * that was live before the spawn names somebody else's server: Astro refused
   * to start beside it, and stopping it would take it from whoever started it.
   * Failures here are swallowed: the caller is about to throw the real reason,
   * and burying it under a cleanup error would be worse than leaving a note in
   * the log.
   */
  private async abortStart(child: ChildProcess): Promise<void> {
    this.child = null;
    this.stopStrategy = null;

    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }

    if (await this.ownLock()) {
      try {
        await this.runAstro(['stop'], TIMEOUTS.SERVER_STOP_COMMAND);
      } catch (error) {
        console.warn(
          'Could not stop the preview server left by a failed start:',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    await this.discardDeadLock();
  }

  /**
   * Delete the lock file when the process it names is gone.
   *
   * `astro preview stop` removes its own; a server killed by signal cannot,
   * so the file outlives it. Astro treats a stale lock as absent, but
   * `astro preview status` reads it too — leaving one behind makes the CLI
   * report a preview server that this check has already shut down.
   */
  private async discardDeadLock(): Promise<void> {
    const lock = await this.readLock();
    if (!lock || this.isProcessAlive(lock.pid)) {
      return;
    }
    try {
      await fs.unlink(join(this.projectRoot, FILES.PREVIEW_LOCK));
    } catch {
      // Already gone, or not ours to remove — either way there is nothing to do.
    }
  }

  /** Astro's preview lock file for this project, or `null` when absent or unusable. */
  private async readLock(): Promise<PreviewLock | null> {
    try {
      const raw = await fs.readFile(join(this.projectRoot, FILES.PREVIEW_LOCK), 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isPreviewLock(parsed)) {
        console.warn('Preview lock file has an unexpected shape, ignoring it');
        return null;
      }
      return { pid: parsed.pid, port: parsed.port, url: parsed.url };
    } catch {
      return null;
    }
  }

  private isProcessAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) {
      return false;
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Signal the server, preferring the child handle over the raw pid.
   *
   * `ChildProcess.kill()` no-ops once the process has been reaped, whereas
   * `process.kill(pid)` on a reaped pid can reach whatever the OS assigned that
   * number next.
   */
  private signal(child: ChildProcess | null, pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
    try {
      if (child?.exitCode === null && child.signalCode === null) {
        child.kill(signal);
        return;
      }
      if (this.isProcessAlive(pid)) {
        process.kill(pid, signal);
      }
    } catch (error) {
      console.warn(
        `Could not send ${signal} to pid ${pid}:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async waitForPortOpen(port: number): Promise<void> {
    const deadline = Date.now() + TIMEOUTS.SERVER_READY;
    do {
      if (await this.isPortOpen(port)) {
        return;
      }
      await this.sleep(DELAYS.PORT_CHECK_INTERVAL);
    } while (Date.now() < deadline);

    throw new Error(
      `Astro reported a preview server on port ${port} but nothing is accepting ` +
        `connections there after ${TIMEOUTS.SERVER_READY / 1000}s.`,
    );
  }

  /** @returns `true` once the port stops accepting connections, `false` on timeout. */
  private async waitForPortClosed(port: number): Promise<boolean> {
    const deadline = Date.now() + TIMEOUTS.SERVER_RELEASE;
    do {
      if (!(await this.isPortOpen(port))) {
        return true;
      }
      await this.sleep(DELAYS.PORT_CHECK_INTERVAL);
    } while (Date.now() < deadline);
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((_resolve) => setTimeout(_resolve, ms));
  }
}

/** The IPv6 loopback, which a server started without `--host` binds on macOS. */
const IPV6_LOOPBACK = '::1';

/**
 * The loopback addresses a lock file's server can be listening on, in the order
 * `listen()` would have tried its URL's host.
 *
 * Astro records `server.urls.local[0]`: `localhost` for a start without
 * `--host` and for a wildcard one, the literal for `--host 127.0.0.1` or
 * `--host ::1`. `listen()` binds the first address `dns.lookup(host, { all:
 * true })` returns (Node v26.9.0 `lib/net.js`). For a start without `--host`,
 * Vite's `getLocalhostAddressIfDiffersFromDNS` (vite 8.2.1) compares the
 * server process's first answer for `localhost` with the resolver's own first
 * answer (a `verbatim` lookup). When they are equal the lock says `localhost`;
 * otherwise it says the server process's address literal. Either way, the
 * first address a `verbatim` lookup of the lock's host returns is the one that
 * start bound, so the host is resolved in `verbatim` order, whatever order this
 * process was started with.
 *
 * The other loopback stays behind it for a wildcard start. A `::` bind answers
 * on both; a `0.0.0.0` one answers on 127.0.0.1 only, so on a machine that
 * resolves `::1` first it is found second, behind a `::1` that is either free
 * or another process's. Only the two loopbacks are kept: they are the hosts the
 * check may scan.
 */
async function lockAddresses(url: string): Promise<string[]> {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
  } catch {
    return [];
  }
  const answers = await new Promise<dns.LookupAddress[]>((_resolve) => {
    dns.lookup(host, { all: true, order: 'verbatim' }, (error, addresses) =>
      _resolve(error ? [] : addresses),
    );
  });
  const loopbacks = answers
    .map(({ address }) => address)
    .filter((address) => address === PREVIEW_HOST || address === IPV6_LOOPBACK);
  return [...new Set(loopbacks)];
}

/**
 * The origin the check scans a server on at `address`. `::1` is named
 * `localhost`, which the browser resolves for itself: `url-validator.ts` lets
 * the check scan `localhost` and 127.0.0.1, never `[::1]`.
 */
function originOf(address: string, port: number): string {
  return address === IPV6_LOOPBACK ? `http://localhost:${port}` : `http://${address}:${port}`;
}

function startupFailure(
  startup: { code: number | null; signal: NodeJS.Signals | null },
  stdout: string,
  stderr: string,
): string {
  const cleanExit = startup.code === 0 && startup.signal === null;
  const how =
    startup.signal !== null ? `was killed by ${startup.signal}` : `exited ${startup.code}`;
  const parts = cleanExit
    ? [
        '`astro preview` exited 0 without leaving a running server: nothing is ' +
          'listening, and no live daemon was recorded. Nothing was started, so ' +
          'there is nothing to check.',
      ]
    : [`Astro preview server failed to start (${how})`];

  if (stderr.trim()) {
    parts.push('\nServer Error Output:', stderr.trim());
  }
  if (stderr.includes('dist') || stderr.includes('Cannot find') || startup.code === 1) {
    parts.push(
      '\nCommon causes:',
      '  • The dist folder is missing - run "pnpm build" first',
      '  • In CI, ensure the build job runs and dist artifact is downloaded',
    );
  }
  if (stdout.trim() && process.env['DEBUG']) {
    parts.push('\nServer Output (DEBUG):', stdout.trim());
  }
  return parts.join('\n');
}
