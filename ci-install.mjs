#!/usr/bin/env node
/**
 * `pnpm install` for this repo's CI jobs, with a stall watchdog.
 *
 *   node ci-install.mjs [pnpm install arguments]
 *
 * Install's `prepare` scripts build the workspace with tsc. On the fleet a tsc there sometimes starts and never
 * finishes, with no output, and the job is killed at its 20 to 40 minute timeout: 10 kills from 2026-11-11 to
 * 2026-11-15, each after every dependency was fetched, linked and its own install script done. Why tsc stops is
 * not yet known (gco-devkit#1236). A green install is never silent for 30 s (48 green jobs, 2026-11-12 to
 * 2026-11-14: longest gap 29 s).
 *
 * So when the install has written nothing for `GCO_INSTALL_STALL_S` seconds (120 by default), this:
 *   1. prints pnpm and every process under it: state, kernel wait channel, CPU time, threads and command;
 *   2. asks each node process for a diagnostic report (every one starts with `--report-on-signal`) and prints
 *      its JavaScript and native stacks, which say where it waits; a node stuck in synchronous JavaScript
 *      cannot answer, so the processes are printed again 5 s later, and a growing CPU time shows it computing;
 *   3. kills the install's process group, removes every node_modules the install wrote, and installs again once.
 * A second stall fails the step.
 *
 * Node built-ins only.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceDirs } from './ci-test-shards.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const ATTEMPTS = 2;

/** A positive whole number of seconds from the environment, or the fallback. */
export function seconds(value, fallback) {
  if (value === undefined || value === '') return fallback;
  if (!/^[1-9]\d*$/.test(value))
    throw new Error(`not a positive whole number of seconds: ${value}`);
  return Number(value);
}

/** NODE_OPTIONS with diagnostic reports on SIGUSR2, written into `dir`. */
export function reportNodeOptions(existing, dir) {
  return [existing, '--report-on-signal', `--report-directory=${dir}`].filter(Boolean).join(' ');
}

/** The fields of a /proc/<pid>/stat line that follow the parenthesised command name. */
export function parseStat(line) {
  const close = line.lastIndexOf(')');
  const comm = line.slice(line.indexOf('(') + 1, close);
  const rest = line.slice(close + 2).split(' ');
  return {
    comm,
    state: rest[0],
    ppid: Number(rest[1]),
    utime: Number(rest[11]),
    stime: Number(rest[12]),
  };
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
      lines.push(
        `  tid=${tid} ${t.comm} state=${t.state} wchan=${read(join(base, 'task', tid, 'wchan')) || '?'} utime=${t.utime}`,
      );
    }
  }
  return lines;
}

/** What a node diagnostic report says about where its process waits. */
export function summariseReport(report) {
  const lines = [
    `report pid=${report.header?.processId} cmd=${(report.header?.commandLine ?? []).join(' ')}`,
  ];
  for (const frame of (report.javascriptStack?.stack ?? []).slice(0, 40))
    lines.push(`  js ${frame.trim()}`);
  for (const frame of (report.nativeStack ?? []).slice(0, 40))
    lines.push(`  native ${frame.symbol}`);
  const handles = (report.libuv ?? []).filter((h) => h.is_active).map((h) => h.type);
  lines.push(`  active libuv handles: ${handles.join(', ') || 'none'}`);
  return lines;
}

/** Every node_modules directory an install writes: the root's and each workspace package's. */
export function nodeModulesDirs(root) {
  return [
    join(root, 'node_modules'),
    ...workspaceDirs(root).map((dir) => join(root, dir, 'node_modules')),
  ];
}

function group(title, lines) {
  console.log(`::group::${title}`);
  for (const line of lines) console.log(line);
  console.log('::endgroup::');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ask every node process for a report, then print what each says. */
async function reportStacks(processes, dir) {
  const before = new Set(readdirSync(dir));
  for (const p of processes) {
    if (!p.comm.startsWith('node')) continue;
    try {
      process.kill(p.pid, 'SIGUSR2');
    } catch {
      /* gone */
    }
  }
  await sleep(5000);
  const lines = [];
  for (const name of readdirSync(dir)) {
    if (before.has(name) || !name.endsWith('.json')) continue;
    try {
      lines.push(...summariseReport(JSON.parse(readFileSync(join(dir, name), 'utf8'))));
    } catch (err) {
      lines.push(`report ${name} unreadable: ${err.message}`);
    }
  }
  return lines.length > 0 ? lines : ['no node process wrote a report'];
}

/** One install. Resolves to its exit code, or to 'stalled' after diagnosing and killing a stalled one. */
export function installOnce({ command, args, cwd, env, stallMs, onStall }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['inherit', 'pipe', 'pipe'],
      detached: true,
    });
    let last = Date.now();
    let stalled = false;
    child.stdout.on('data', (chunk) => {
      last = Date.now();
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      last = Date.now();
      process.stderr.write(chunk);
    });
    const timer = setInterval(
      async () => {
        if (stalled || Date.now() - last < stallMs) return;
        stalled = true;
        clearInterval(timer);
        await onStall(child.pid, Math.round((Date.now() - last) / 1000));
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      },
      Math.min(5000, stallMs),
    );
    child.on('error', (err) => {
      clearInterval(timer);
      console.error(`ci-install: cannot start ${command}: ${err.message}`);
      resolve(1);
    });
    child.on('close', (code, signal) => {
      clearInterval(timer);
      resolve(stalled ? 'stalled' : (code ?? (signal ? 1 : 0)));
    });
  });
}

async function main() {
  const stallMs = seconds(process.env.GCO_INSTALL_STALL_S, 120) * 1000;
  const reports = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'ci-install-reports-'));
  const env = {
    ...process.env,
    NODE_OPTIONS: reportNodeOptions(process.env.NODE_OPTIONS, reports),
  };
  const args = ['install', ...process.argv.slice(2)];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const result = await installOnce({
      command: 'pnpm',
      args,
      cwd: ROOT,
      env,
      stallMs,
      onStall: async (pid, silentS) => {
        console.log(
          `::error title=Install stalled::pnpm install wrote nothing for ${silentS} s (attempt ${attempt} of ${ATTEMPTS}); ` +
            `process states and stacks follow in the log`,
        );
        const before = processTree(pid);
        group(`ci-install: the stalled install's processes (pnpm is pid ${pid})`, describe(before));
        group('ci-install: node diagnostic reports', await reportStacks(before, reports));
        // A node busy in a synchronous loop never runs its report handler; its CPU time, 5 s on, says so instead.
        group(
          'ci-install: the same processes 5 s later (utime grows only if one is computing)',
          describe(processTree(pid)),
        );
      },
    });
    if (result !== 'stalled') process.exit(result);
    if (attempt < ATTEMPTS) {
      for (const dir of nodeModulesDirs(ROOT)) rmSync(dir, { recursive: true, force: true });
      console.log(
        `ci-install: killed the stalled install and removed node_modules; installing again`,
      );
    }
  }
  console.error(`ci-install: the install stalled on all ${ATTEMPTS} attempts`);
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
