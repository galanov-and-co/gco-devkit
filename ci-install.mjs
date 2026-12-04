#!/usr/bin/env node
/**
 * `pnpm install` for this repo's CI jobs, with a stall watchdog.
 *
 *   node ci-install.mjs [pnpm install arguments]
 *
 * Install's `prepare` scripts build the workspace with tsc. On the fleet a tsc there sometimes starts and never
 * finishes, with no output, and the job is killed at its 20 to 40 minute timeout: 10 kills from 2026-11-11 to
 * 2026-11-15, each after every dependency was fetched, linked and its own install script done. Why tsc stops is
 * not yet known (gco-devkit#1236). The longest silent gap in 327 green fleet installs (2026-11-12 to 2026-11-15)
 * is 29 s; hosted runners are unmeasured.
 *
 * So when the install has written nothing for `GCO_INSTALL_STALL_S` seconds (120 by default), this:
 *   1. prints pnpm and every process under it: state, kernel wait channel, CPU time per thread, and command;
 *   2. asks each node process that catches SIGUSR2 for a diagnostic report, and prints its active libuv handles in
 *      full (fd, endpoint, path, timer), which say what a process idle in its event loop waits on. A node that
 *      writes none is busy in JavaScript or blocked in a synchronous call; step 3 tells which;
 *   3. prints the processes again 5 s later and says, from CPU time, state and wait channel, what each did: computing
 *      (CPU time grew), waiting (with its wait channel, current syscall and open files), or gone. For each computing
 *      node that catches SIGUSR1 it opens the inspector, pauses the JavaScript and prints the stack it was running;
 *   4. kills the install's process group, removes every node_modules the install wrote, and installs again once.
 * A second stall fails the step.
 *
 * Every stall is an `Install stalled` annotation and a line in the job summary. To list them, see
 * gco-devkit#1236. The retry goes once #1236 closes with the cause fixed; the diagnosis stays until then too.
 *
 * Node built-ins only.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceDirs } from './ci-test-shards.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
export const ATTEMPTS = 2;

/** A positive whole number of seconds from the environment, or the fallback. */
export function seconds(value, fallback) {
  if (value === undefined || value === '') return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`not a positive whole number of seconds: ${value}`);
  return Number(value);
}

/**
 * NODE_OPTIONS for every node under the install: a report on SIGUSR2, written into `dir` without the environment
 * (it holds the registry token), and an inspector on a free port when SIGUSR1 opens one.
 */
export function diagnosticNodeOptions(existing, dir) {
  return [existing, '--report-on-signal', '--report-exclude-env', `--report-directory=${dir}`, '--inspect-port=0']
    .filter(Boolean)
    .join(' ');
}

/** The fields of a /proc/<pid>/stat line that follow the parenthesised command name. */
export function parseStat(line) {
  const close = line.lastIndexOf(')');
  const comm = line.slice(line.indexOf('(') + 1, close);
  const rest = line.slice(close + 2).split(' ');
  return { comm, state: rest[0], ppid: Number(rest[1]), utime: Number(rest[11]), stime: Number(rest[12]) };
}

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** `root` and every process below it, from /proc, parents before children. Empty where there is no /proc. */
export function processTree(root, proc = '/proc') {
  if (!existsSync(proc)) return [];
  const all = new Map();
  for (const name of readdirSync(proc)) {
    if (!/^\d+$/.test(name)) continue;
    const stat = read(join(proc, name, 'stat'));
    if (stat) all.set(Number(name), { pid: Number(name), ...parseStat(stat) });
  }
  const out = all.has(root) ? [all.get(root)] : [];
  const walk = (pid) => {
    for (const p of all.values()) {
      if (p.ppid === pid) {
        out.push(p);
        walk(p.pid);
      }
    }
  };
  walk(root);
  return out;
}

/** One block per process: the facts that say where it waits. */
export function describe(processes, proc = '/proc') {
  const lines = [];
  for (const p of processes) {
    const base = join(proc, String(p.pid));
    const cmd = read(join(base, 'cmdline')).replaceAll('\0', ' ').trim();
    let cwd = '';
    try {
      cwd = readlinkSync(join(base, 'cwd'));
    } catch {
      /* gone, or not ours to read */
    }
    lines.push(
      `pid=${p.pid} ppid=${p.ppid} state=${p.state} wchan=${read(join(base, 'wchan')) || '?'} ` +
        `utime=${p.utime} stime=${p.stime} cwd=${cwd} cmd=${cmd}`,
    );
    let tasks = [];
    try {
      tasks = readdirSync(join(base, 'task'));
    } catch {
      /* gone */
    }
    for (const tid of tasks) {
      const t = parseStat(read(join(base, 'task', tid, 'stat')) || '0 (?) ? 0');
      const wchan = read(join(base, 'task', tid, 'wchan')) || '?';
      lines.push(`  tid=${tid} ${t.comm} state=${t.state} wchan=${wchan} utime=${t.utime}`);
    }
  }
  return lines;
}

/**
 * Whether `pid` catches `signal`, from the SigCgt mask in /proc/<pid>/status. A node started without the diagnostic
 * flags does not catch SIGUSR2, and sending it one would end the install, so only a catching process is signalled.
 */
export function catches(pid, signal, proc = '/proc') {
  const mask = /^SigCgt:\s*([0-9a-f]+)$/m.exec(read(join(proc, String(pid), 'status')))?.[1];
  if (!mask) return false;
  return ((BigInt(`0x${mask}`) >> BigInt(constants.signals[signal] - 1)) & 1n) === 1n;
}

const MAX_FDS = 40;

/** What a process that is not computing waits on: its wait channel, its current syscall and its open files. */
export function waitingOn(pid, proc = '/proc') {
  const base = join(proc, String(pid));
  const fds = [];
  try {
    for (const fd of readdirSync(join(base, 'fd')).sort((a, b) => a - b)) {
      try {
        fds.push(`${fd}->${readlinkSync(join(base, 'fd', fd))}`);
      } catch {
        /* closed meanwhile */
      }
    }
  } catch {
    /* gone, or not ours to read */
  }
  return { wchan: read(join(base, 'wchan')) || '?', syscall: read(join(base, 'syscall')).trim() || '?', fds };
}

/**
 * What each process in `before` did by `after`, `windowMs` apart, from evidence alone: `gone`; `computing`, when its
 * CPU time grew by a fifth of one CPU over the window (20 clock ticks a second on Linux, 100 over the 5 s default), or
 * when it grew at all, the process was running (R) at the second look, and it was running at the first look too or is
 * still runnable (wait channel 0) when classified, which is how a process starved of CPU on a loaded box looks; or
 * `waiting`, with what it waits on. An idle node still wakes for its timers, so a tick or two while sleeping is not
 * computing.
 */
export function classify(before, after, { proc = '/proc', windowMs = 5000 } = {}) {
  const minTicks = windowMs / 50;
  const now = new Map(after.map((p) => [p.pid, p]));
  return before.map(({ pid, comm, state, utime, stime }) => {
    const q = now.get(pid);
    if (!q || q.state === 'Z' || q.state === 'X') return { pid, comm, kind: 'gone' };
    const ticks = q.utime + q.stime - (utime + stime);
    const stillRunnable = () => read(join(proc, String(pid), 'wchan')).trim() === '0';
    if (ticks >= minTicks || (q.state === 'R' && ticks > 0 && (state === 'R' || stillRunnable()))) {
      return { pid, comm, kind: 'computing', ticks, state: q.state };
    }
    return { pid, comm, kind: 'waiting', ticks, state: q.state, ...waitingOn(pid, proc) };
  });
}

/** classify's verdicts, one line per process, and the open files of each waiting one. */
export function describeActivity(activity) {
  const lines = [];
  for (const a of activity) {
    const head = `pid=${a.pid} ${a.comm}`;
    if (a.kind === 'gone') lines.push(`${head}: gone`);
    else if (a.kind === 'computing') lines.push(`${head}: computing (+${a.ticks} CPU ticks, state=${a.state})`);
    else {
      lines.push(`${head}: waiting (+${a.ticks} CPU ticks, state=${a.state}) wchan=${a.wchan} syscall=${a.syscall}`);
      const more = a.fds.length > MAX_FDS ? ` (+${a.fds.length - MAX_FDS} more)` : '';
      lines.push(`  fds ${a.fds.slice(0, MAX_FDS).join(' ') || 'none readable'}${more}`);
    }
  }
  return lines;
}

/** What a node diagnostic report says about where its process waits: its JS stack if any, and its live handles. */
export function summariseReport(report) {
  const lines = [`report pid=${report.header?.processId} cmd=${(report.header?.commandLine ?? []).join(' ')}`];
  const stack = (report.javascriptStack?.stack ?? []).map((frame) => frame.trim()).filter(Boolean);
  for (const frame of stack.slice(0, 40)) lines.push(`  js ${frame}`);
  if (stack.length === 0) lines.push('  js: none running (the process was idle in its event loop)');
  const handles = (report.libuv ?? []).filter((h) => h.is_active && h.type !== 'loop');
  for (const { is_active, is_referenced, ...handle } of handles) {
    lines.push(`  handle ${JSON.stringify({ ...handle, referenced: is_referenced })}`);
  }
  if (handles.length === 0) lines.push('  handle: none active');
  return lines;
}

/** The local ports `pid` listens on over TCP, from its socket fds and /proc/<pid>/net/tcp{,6}. */
export function listeningPorts(pid, proc = '/proc') {
  const inodes = new Set();
  try {
    for (const fd of readdirSync(join(proc, String(pid), 'fd'))) {
      try {
        const link = readlinkSync(join(proc, String(pid), 'fd', fd));
        const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1];
        if (inode) inodes.add(inode);
      } catch {
        /* closed meanwhile */
      }
    }
  } catch {
    return [];
  }
  const ports = [];
  for (const table of ['tcp', 'tcp6']) {
    for (const row of read(join(proc, String(pid), 'net', table)).split('\n').slice(1)) {
      const cols = row.trim().split(/\s+/);
      if (cols.length < 10 || cols[3] !== '0A' || !inodes.has(cols[9])) continue;
      ports.push(Number.parseInt(cols[1].split(':').pop(), 16));
    }
  }
  return ports;
}

/** One frame of a Debugger.paused event, as a line. */
export function formatFrame(frame, scripts) {
  const url = frame.url || scripts.get(frame.location?.scriptId) || '(anonymous script)';
  const line = (frame.location?.lineNumber ?? -1) + 1;
  const column = (frame.location?.columnNumber ?? -1) + 1;
  return `  js at ${frame.functionName || '(anonymous)'} (${url}:${line}:${column})`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = check();
    if (value) return value;
  }
  return undefined;
}

/**
 * The JavaScript stack a busy node is running: open its inspector with SIGUSR1, pause it and read the frames.
 * A report cannot give this, because its handler runs on the same thread the busy loop holds.
 */
export async function inspectorStack(pid, { timeoutMs = 5000 } = {}) {
  const before = new Set(listeningPorts(pid));
  process.kill(pid, 'SIGUSR1');
  const port = await until(() => listeningPorts(pid).find((p) => !before.has(p)), timeoutMs);
  if (!port) return [`inspector pid=${pid}: no inspector port opened within ${timeoutMs} ms`];
  const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  const targets = await list.json();
  const url = targets[0]?.webSocketDebuggerUrl;
  if (!url) return [`inspector pid=${pid}: port ${port} lists no target`];
  const ws = new WebSocket(url);
  const scripts = new Map();
  try {
    const paused = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no pause within ${timeoutMs} ms`)), timeoutMs);
      ws.addEventListener('error', () => reject(new Error('the inspector socket failed')));
      ws.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        if (message.method === 'Debugger.scriptParsed') scripts.set(message.params.scriptId, message.params.url);
        if (message.method === 'Debugger.paused') {
          clearTimeout(timer);
          resolve(message.params);
        }
      });
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }));
        ws.send(JSON.stringify({ id: 2, method: 'Debugger.pause' }));
      });
    });
    ws.send(JSON.stringify({ id: 3, method: 'Debugger.resume' }));
    return [`inspector pid=${pid}:`, ...paused.callFrames.slice(0, 40).map((f) => formatFrame(f, scripts))];
  } catch (err) {
    return [`inspector pid=${pid}: ${err.message}`];
  } finally {
    ws.close();
  }
}

/** Every node_modules directory an install writes: the root's and each workspace package's. */
export function nodeModulesDirs(root) {
  return [join(root, 'node_modules'), ...workspaceDirs(root).map((dir) => join(root, dir, 'node_modules'))];
}

/** Remove what an install wrote, so the next one starts clean and reruns every `prepare`. */
export function removeNodeModules(root) {
  for (const dir of nodeModulesDirs(root)) rmSync(dir, { recursive: true, force: true });
}

function group(title, lines, log) {
  log(`::group::${title}`);
  for (const line of lines) log(line);
  log('::endgroup::');
}

const alive = (pid, proc) => !['', 'Z', 'X'].includes(parseStat(read(join(proc, String(pid), 'stat')) || '0 () ').state);

/** Ask every node process that catches SIGUSR2 for a report, then print what each says. */
export async function reports(processes, dir, { proc = '/proc', waitMs = 5000 } = {}) {
  const before = new Set(readdirSync(dir));
  const lines = [];
  const asked = [];
  for (const p of processes) {
    if (!p.comm.startsWith('node')) continue;
    if (!catches(p.pid, 'SIGUSR2', proc)) {
      lines.push(`report pid=${p.pid}: not asked; it does not catch SIGUSR2, so the signal would end it`);
      continue;
    }
    try {
      process.kill(p.pid, 'SIGUSR2');
      asked.push(p.pid);
    } catch {
      lines.push(`report pid=${p.pid}: gone before it was asked`);
    }
  }
  // The wait also spaces the two looks at CPU time, so it runs even when no node was asked.
  await sleep(waitMs);
  const answered = new Set();
  for (const name of readdirSync(dir)) {
    if (before.has(name) || !name.endsWith('.json')) continue;
    try {
      const report = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      answered.add(report.header?.processId);
      lines.push(...summariseReport(report));
    } catch (err) {
      lines.push(`report ${name} unreadable: ${err.message}`);
    }
  }
  for (const pid of asked) {
    if (answered.has(pid)) continue;
    lines.push(
      alive(pid, proc)
        ? `report pid=${pid}: none written; its JavaScript thread is busy or blocked in a synchronous call (what each process did, below, says which)`
        : `report pid=${pid}: none written; the process is gone`,
    );
  }
  return lines.length > 0 ? lines : ['no node process to ask'];
}

/** Print everything that says where the stalled install under `pid` waits. `inspectMs` limits each inspector wait. */
export async function diagnose(
  pid,
  reportDir,
  { log = console.log, proc = '/proc', waitMs = 5000, inspectMs = 5000 } = {},
) {
  const before = processTree(pid, proc);
  group(`ci-install: the stalled install's processes (pnpm is pid ${pid})`, describe(before, proc), log);
  group(
    'ci-install: node diagnostic reports (active handles, and a JS stack if one was running)',
    await reports(before, reportDir, { proc, waitMs }),
    log,
  );
  const after = processTree(pid, proc);
  group(`ci-install: the same processes ${waitMs / 1000} s later`, describe(after, proc), log);
  const activity = classify(before, after, { proc, windowMs: waitMs });
  group('ci-install: what each process did in between (computing, waiting and on what, or gone)', describeActivity(activity), log);
  const stacks = [];
  for (const { pid: busy } of activity.filter((a) => a.kind === 'computing' && a.comm.startsWith('node'))) {
    if (!catches(busy, 'SIGUSR1', proc)) {
      stacks.push(`inspector pid=${busy}: not opened; it does not catch SIGUSR1`);
      continue;
    }
    const stack = inspectorStack(busy, { timeoutMs: inspectMs });
    stacks.push(...(await stack.catch((err) => [`inspector pid=${busy}: ${err.message}`])));
  }
  group('ci-install: JS stacks of the computing node processes (inspector)', stacks.length > 0 ? stacks : ['no node process was computing'], log);
}

const exitCode = (code, signal) => code ?? 128 + (constants.signals[signal] ?? 0);

/**
 * One install. Resolves to `{ code }` when it ends on its own, or `{ stalled: true }` once a stall was diagnosed and
 * the install's process group killed. An install that ends on its own during the diagnosis keeps its own code.
 */
export function installOnce({ command, args, cwd, env, stallMs, onStall, onSpawn = () => {} }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: ['inherit', 'pipe', 'pipe'], detached: true });
    onSpawn(child);
    let last = Date.now();
    let killed = false;
    let diagnosis = Promise.resolve();
    const forward = (stream, out) =>
      stream.on('data', (chunk) => {
        last = Date.now();
        out.write(chunk);
      });
    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
    const timer = setInterval(() => {
      if (Date.now() - last < stallMs) return;
      clearInterval(timer);
      diagnosis = (async () => {
        try {
          await onStall(child.pid, Math.round((Date.now() - last) / 1000));
        } catch (err) {
          console.log(`ci-install: the diagnosis failed: ${err?.stack ?? err}`);
        } finally {
          // An install that ended during the diagnosis keeps its own code; the kill then only frees its pipes.
          killed = child.exitCode === null && child.signalCode === null;
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* already gone */
          }
        }
      })();
    }, Math.min(5000, stallMs));
    child.on('error', (err) => {
      clearInterval(timer);
      console.error(`ci-install: cannot start ${command}: ${err.message}`);
      resolve({ code: 1 });
    });
    child.on('close', async (code, signal) => {
      clearInterval(timer);
      await diagnosis;
      resolve(killed ? { stalled: true } : { code: exitCode(code, signal) });
    });
  });
}

/** Install up to `attempts` times: a stall cleans the tree and tries again; any other end is final. */
export async function installWithRetry({ attempt, clean, attempts = ATTEMPTS, log = console.log }) {
  for (let n = 1; n <= attempts; n++) {
    const result = await attempt(n);
    if (!result.stalled) return result.code;
    if (n < attempts) {
      clean();
      log('ci-install: killed the stalled install and removed node_modules; installing again');
    }
  }
  log(`ci-install: the install stalled on all ${attempts} attempts`);
  return 1;
}

/** A stall as an annotation, and as a line on the run's summary page when there is one. */
export function recordStall(attempt, silentS, { env = process.env, log = console.log } = {}) {
  const text = `pnpm install wrote nothing for ${silentS} s (attempt ${attempt} of ${ATTEMPTS}); process states and stacks follow in the log`;
  log(`::error title=Install stalled::${text}`);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `**Install stalled**: ${text}. See gco-devkit#1236.\n`);
  }
}

async function main() {
  const stallMs = seconds(process.env.GCO_INSTALL_STALL_S, 120) * 1000;
  const reportDir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'ci-install-reports-'));
  const env = { ...process.env, NODE_OPTIONS: diagnosticNodeOptions(process.env.NODE_OPTIONS, reportDir) };
  let current;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      try {
        if (current) process.kill(-current.pid, signal);
      } catch {
        /* already gone */
      }
      process.exit(128 + constants.signals[signal]);
    });
  }
  const code = await installWithRetry({
    attempt: (n) =>
      installOnce({
        command: 'pnpm',
        args: ['install', ...process.argv.slice(2)],
        cwd: ROOT,
        env,
        stallMs,
        onSpawn: (child) => (current = child),
        onStall: async (pid, silentS) => {
          recordStall(n, silentS);
          await diagnose(pid, reportDir);
        },
      }),
    clean: () => removeNodeModules(ROOT),
  });
  process.exit(code);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
