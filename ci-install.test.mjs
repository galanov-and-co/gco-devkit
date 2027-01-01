import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';

import {
  ATTEMPTS,
  catches,
  classify,
  describeActivity,
  diagnose,
  diagnosticNodeOptions,
  formatFrame,
  inspectorStack,
  installOnce,
  installWithRetry,
  listeningPorts,
  nodeModulesDirs,
  parseStat,
  processTree,
  recordStall,
  removeNodeModules,
  reports,
  seconds,
  summariseReport,
  waitingOn,
} from './ci-install.mjs';

const node = process.execPath;
const hasProc = existsSync('/proc/self/stat');
const scratch = mkdtempSync(join(tmpdir(), 'ci-install-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const tmp = () => mkdtempSync(join(scratch, 'case-'));
/** Dead: no such process, or a zombie no init has reaped yet (a container whose pid 1 is this test). */
const gone = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return err.code === 'ESRCH';
  }
  if (!hasProc) return false;
  try {
    return parseStat(readFileSync(`/proc/${pid}/stat`, 'utf8')).state === 'Z';
  } catch (err) {
    // Reaped between the two looks.
    if (err.code === 'ENOENT' || err.code === 'ESRCH') return true;
    throw err;
  }
};
/**
 * How long one wait on a single event may take: a pid written, a line printed, an exit, a process gone. The suite
 * passes with it on one CPU shared with 32 busy loops.
 */
const LIMIT_MS = 10_000;
/**
 * The limit for each of the inspector's three waits (the port, the HTTP fetch, the pause). On one CPU shared with 32 busy
 * loops the fetch took up to 12.4 s and the pause 9.7 s. On a green run each wait ends once its answer is in.
 */
const INSPECT_MS = 30_000;
// Each test's timeout is above the sum of every limit it can wait out, so a regression fails on the named limit, not
// on the timeout. Diagnose on a blocked node counts 15 s of inspector waits per misclassed node, and one such node:
// 47 s under 60 s. All three misclassed would be 77 s; only a broken classify causes that, and the test's own
// assertion fails first.
/**
 * `check()` polled until it holds, or false after `ms`. Every wait in this file is on an event, never a fixed sleep:
 * the suite gates Build setup on loaded fleet runners, and a sleep long enough there is slow everywhere else.
 */
async function until(check, ms = LIMIT_MS) {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 20))) {
    if (check()) return true;
    if (Date.now() >= end) return false;
  }
}
/** `promise`, or a failure that names `what` once `ms` has passed, so a regression fails as itself, not as a timeout. */
function within(promise, what, ms = LIMIT_MS) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} within ${ms} ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
/** Resolves once `stream` has carried `text`. */
const lineFrom = (stream, text) =>
  new Promise((resolve) => stream.on('data', (chunk) => String(chunk).includes(text) && resolve()));
const kill = (pid) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* gone */
  }
};

/**
 * installOnce for a test. Each install's process group is killed after the test's own assertions have run, so a
 * regression that leaves it running fails the test instead of holding `node --test` open, and this cleanup cannot
 * hide that regression from the assertions.
 */
const spawned = [];
afterEach(() => {
  for (const pid of spawned.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});
const install = (options) =>
  installOnce({ cwd: process.cwd(), env: process.env, onSpawn: (c) => spawned.push(c.pid), ...options });

const SPIN = 'function spinInTheRegexScanner() { for (;;) {} } spinInTheRegexScanner()';

test('seconds takes a positive whole number, or the fallback when unset', () => {
  assert.equal(seconds(undefined, 300), 300);
  assert.equal(seconds('', 300), 300);
  assert.equal(seconds('45', 300), 45);
  for (const bad of ['0', '-5', '1.5', '5m', ' 5']) assert.throws(() => seconds(bad, 300), /positive whole number/);
});

test('diagnosticNodeOptions keeps existing options, keeps the environment out of reports, and frees the port', () => {
  const flags = '--report-on-signal --report-exclude-env --report-directory=/r --inspect-port=0';
  assert.equal(diagnosticNodeOptions(undefined, '/r'), flags);
  assert.equal(diagnosticNodeOptions('--max-old-space-size=4096', '/r'), `--max-old-space-size=4096 ${flags}`);
});

test('parseStat reads past a command name holding spaces and parentheses', () => {
  const line = '4242 (node (tsc) x) S 4200 4242 4242 0 -1 4194560 100 0 0 0 731 52 0 0 20 0 11 0';
  assert.deepEqual(parseStat(line), { comm: 'node (tsc) x', state: 'S', ppid: 4200, utime: 731, stime: 52 });
});

test('processTree lists the root, then each process below it, and nothing else', () => {
  const proc = tmp();
  const stat = (pid, comm, ppid) => {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (${comm}) S ${ppid} 0 0 0 -1 0 0 0 0 0 5 1 0`);
  };
  stat(10, 'node', 1);
  stat(11, 'sh', 10);
  stat(12, 'node', 11);
  stat(13, 'node', 1);
  mkdirSync(join(proc, 'self'));
  assert.deepEqual(
    processTree(10, proc).map((p) => [p.pid, p.comm]),
    [
      [10, 'node'],
      [11, 'sh'],
      [12, 'node'],
    ],
  );
  assert.deepEqual(processTree(10, join(proc, 'absent')), []);
});

test('catches reads the signal bit from SigCgt, and says no when the mask or the process is missing', () => {
  const proc = tmp();
  const bit = (signal) => 1n << BigInt(constants.signals[signal] - 1);
  mkdirSync(join(proc, '5'));
  writeFileSync(join(proc, '5', 'status'), `Name:\tnode\nSigCgt:\t${bit('SIGUSR2').toString(16).padStart(16, '0')}\n`);
  assert.equal(catches(5, 'SIGUSR2', proc), true);
  assert.equal(catches(5, 'SIGUSR1', proc), false);
  assert.equal(catches(6, 'SIGUSR2', proc), false);
});

test('classify says computing, waiting and on what, or gone, from CPU time and state alone', () => {
  const proc = tmp();
  mkdirSync(join(proc, '2', 'fd'), { recursive: true });
  writeFileSync(join(proc, '2', 'wchan'), 'pipe_read');
  writeFileSync(join(proc, '2', 'syscall'), '63 0x13 0xffff 0x10000 0x0 0x0 0x0 0xffff 0xffff\n');
  symlinkSync('/dev/null', join(proc, '2', 'fd', '0'));
  symlinkSync('pipe:[4242]', join(proc, '2', 'fd', '19'));
  // The wait channel at the classifying look: 0 while runnable (on a CPU or waiting for one), a kernel symbol once
  // blocked.
  for (const [pid, wchan] of [[10, '0'], [11, 'ep_poll'], [12, '0'], [13, '0']]) {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), 'wchan'), wchan);
  }
  const p = (pid, utime, state = 'S') => ({ pid, comm: 'node', state, utime, stime: 1 });
  const activity = classify(
    [
      ...[p(1, 10), p(2, 10), p(3, 10), p(4, 10), p(5, 10, 'R'), p(6, 10, 'R'), p(7, 10), p(8, 10, 'R'), p(9, 10, 'R')],
      ...[p(10, 10), p(11, 10), p(12, 10), p(13, 10), p(14, 10)],
    ],
    [
      ...[p(1, 450, 'R'), p(2, 12), p(4, 10, 'Z'), p(5, 89, 'R'), p(6, 10, 'R'), p(7, 11, 'R'), p(8, 12), p(9, 11, 'R')],
      ...[p(10, 104, 'R'), p(11, 104, 'R'), p(12, 10, 'R'), p(13, 104), p(14, 55)],
    ],
    { proc },
  );
  assert.deepEqual(activity, [
    { pid: 1, comm: 'node', kind: 'computing', ticks: 440, state: 'R' },
    {
      pid: 2,
      comm: 'node',
      kind: 'waiting',
      ticks: 2,
      state: 'S',
      wchan: 'pipe_read',
      syscall: '63 0x13 0xffff 0x10000 0x0 0x0 0x0 0xffff 0xffff',
      fds: ['0->/dev/null', '19->pipe:[4242]'],
    },
    { pid: 3, comm: 'node', kind: 'gone' },
    { pid: 4, comm: 'node', kind: 'gone' },
    // Running at both looks and gaining CPU, but starved of it on a loaded box: still computing.
    { pid: 5, comm: 'node', kind: 'computing', ticks: 79, state: 'R' },
    // Running at both looks with no CPU gained, or caught running once after a timer wakeup: not computing.
    { pid: 6, comm: 'node', kind: 'waiting', ticks: 0, state: 'R', wchan: '?', syscall: '?', fds: [] },
    { pid: 7, comm: 'node', kind: 'waiting', ticks: 1, state: 'R', wchan: '?', syscall: '?', fds: [] },
    // Running at the first look, then asleep at the second: it stopped computing, so it is waiting.
    { pid: 8, comm: 'node', kind: 'waiting', ticks: 2, state: 'S', wchan: '?', syscall: '?', fds: [] },
    // Running at both looks: a single tick gained is enough.
    { pid: 9, comm: 'node', kind: 'computing', ticks: 1, state: 'R' },
    // Asleep at the first look, as a spinner that just wrote its pid file is, then running at the second and still
    // runnable (state R, wait channel 0) when classified, with 94 ticks gained on a loaded box: computing.
    { pid: 10, comm: 'node', kind: 'computing', ticks: 94, state: 'R' },
    // The same, but blocked in epoll by the time its wait channel is read: assumed to be a timer wakeup, so waiting.
    { pid: 11, comm: 'node', kind: 'waiting', ticks: 94, state: 'R', wchan: 'ep_poll', syscall: '?', fds: [] },
    // Runnable at the second look with no CPU gained, or asleep at the second look: waiting.
    { pid: 12, comm: 'node', kind: 'waiting', ticks: 0, state: 'R', wchan: '0', syscall: '?', fds: [] },
    { pid: 13, comm: 'node', kind: 'waiting', ticks: 94, state: 'S', wchan: '0', syscall: '?', fds: [] },
    // Asleep at both looks with 45 ticks, under a fifth of one CPU over the 5 s default window: waiting.
    { pid: 14, comm: 'node', kind: 'waiting', ticks: 45, state: 'S', wchan: '?', syscall: '?', fds: [] },
  ]);
  // The threshold scales with the window: over 2 s a fifth of one CPU is 40 ticks, so 45 and 40 are computing and 39
  // is not.
  assert.deepEqual(
    classify([p(14, 10), p(15, 10), p(16, 10)], [p(14, 55), p(15, 50), p(16, 49)], { proc, windowMs: 2000 }),
    [
      { pid: 14, comm: 'node', kind: 'computing', ticks: 45, state: 'S' },
      { pid: 15, comm: 'node', kind: 'computing', ticks: 40, state: 'S' },
      { pid: 16, comm: 'node', kind: 'waiting', ticks: 39, state: 'S', wchan: '?', syscall: '?', fds: [] },
    ],
  );
  assert.deepEqual(describeActivity(activity.slice(0, 4)), [
    'pid=1 node: computing (+440 CPU ticks, state=R)',
    'pid=2 node: waiting (+2 CPU ticks, state=S) wchan=pipe_read syscall=63 0x13 0xffff 0x10000 0x0 0x0 0x0 0xffff 0xffff',
    '  fds 0->/dev/null 19->pipe:[4242]',
    'pid=3 node: gone',
    'pid=4 node: gone',
  ]);
  assert.deepEqual(waitingOn(9, proc), { wchan: '?', syscall: '?', fds: [] });
});

test('recordStall writes the annotation, and a job summary line when the run has a summary', () => {
  const lines = [];
  const summary = join(tmp(), 'summary.md');
  recordStall(1, 121, { env: { GITHUB_STEP_SUMMARY: summary }, log: (line) => lines.push(line) });
  const text = `pnpm install wrote nothing for 121 s (attempt 1 of ${ATTEMPTS}); process states and stacks follow in the log`;
  assert.deepEqual(lines, [`::error title=Install stalled::${text}`]);
  assert.equal(readFileSync(summary, 'utf8'), `**Install stalled**: ${text}. See gco-devkit#1236.\n`);
  recordStall(2, 130, { env: {}, log: () => {} });
});

test('summariseReport prints the JS stack, or says none ran, and every active handle in full', () => {
  const lines = summariseReport({
    header: { processId: 7, commandLine: ['node', 'tsc'] },
    javascriptStack: { message: '', errorProperties: {} },
    libuv: [
      { type: 'pipe', is_active: true, is_referenced: true, fd: 12, writeQueueSize: 0, readable: true },
      { type: 'tcp', is_active: true, is_referenced: true, fd: 20, remoteEndpoint: { host: '10.0.0.1', port: 443 } },
      { type: 'timer', is_active: false },
      { type: 'loop', is_active: true },
    ],
  });
  assert.deepEqual(lines, [
    'report pid=7 cmd=node tsc',
    '  js: none running (the process was idle in its event loop)',
    '  handle {"type":"pipe","fd":12,"writeQueueSize":0,"readable":true,"referenced":true}',
    '  handle {"type":"tcp","fd":20,"remoteEndpoint":{"host":"10.0.0.1","port":443},"referenced":true}',
  ]);
  assert.deepEqual(summariseReport({ header: {}, javascriptStack: { stack: ['at f (a.js:1:1)'] } }).slice(1), [
    '  js at f (a.js:1:1)',
    '  handle: none active',
  ]);
});

test('formatFrame names the function, the script and the 1-based position', () => {
  const scripts = new Map([['9', 'file:///repo/node_modules/typescript/lib/typescript.js']]);
  assert.equal(
    formatFrame({ functionName: 'scan', url: '', location: { scriptId: '9', lineNumber: 99, columnNumber: 4 } }, scripts),
    '  js at scan (file:///repo/node_modules/typescript/lib/typescript.js:100:5)',
  );
  assert.equal(
    formatFrame({ functionName: '', url: 'x.js', location: { scriptId: '1', lineNumber: 0, columnNumber: 0 } }, scripts),
    '  js at (anonymous) (x.js:1:1)',
  );
});

test('nodeModulesDirs lists the root and every workspace package, and removeNodeModules removes them all', () => {
  const root = tmp();
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "tools/*"\n  - docs\n');
  for (const dir of ['node_modules/.pnpm', 'tools/a/node_modules/x', 'tools/b/node_modules', 'docs/node_modules']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  mkdirSync(join(root, 'tools', 'a', 'dist'));
  assert.deepEqual(nodeModulesDirs(root).sort(), [
    join(root, 'docs', 'node_modules'),
    join(root, 'node_modules'),
    join(root, 'tools', 'a', 'node_modules'),
    join(root, 'tools', 'b', 'node_modules'),
  ]);
  removeNodeModules(root);
  for (const dir of nodeModulesDirs(root)) assert.equal(existsSync(dir), false, dir);
  assert.equal(existsSync(join(root, 'tools', 'a', 'dist')), true);
});

/** installWithRetry over scripted attempt results, recording what it did. */
async function retry(results) {
  const calls = [];
  const code = await installWithRetry({
    attempt: async (n) => {
      calls.push(`attempt ${n}`);
      return results[n - 1];
    },
    clean: () => calls.push('clean'),
    log: () => {},
  });
  return { code, calls };
}

test('installWithRetry: a stall cleans the tree and installs again, which decides the result', async () => {
  assert.equal(ATTEMPTS, 2);
  assert.deepEqual(await retry([{ stalled: true }, { code: 0 }]), {
    code: 0,
    calls: ['attempt 1', 'clean', 'attempt 2'],
  });
});

test('installWithRetry: a second stall fails the step', async () => {
  assert.deepEqual(await retry([{ stalled: true }, { stalled: true }, { code: 0 }]), {
    code: 1,
    calls: ['attempt 1', 'clean', 'attempt 2'],
  });
});

test('installWithRetry: an install that fails without stalling is not retried', async () => {
  assert.deepEqual(await retry([{ code: 3 }, { code: 0 }]), { code: 3, calls: ['attempt 1'] });
  assert.deepEqual(await retry([{ code: 0 }]), { code: 0, calls: ['attempt 1'] });
});

test('installOnce passes through the exit code of an install that keeps writing', { timeout: 30_000 }, async () => {
  // The install writes every 50 ms until at least 500 ms past twice stallMs. The watchdog checks every stallMs, so at
  // least two checks fall inside the install, the second one past stallMs after any start: an install outlives them
  // only because each write resets the timer. A shell starts in a few milliseconds, where a node takes ~50 ms of CPU,
  // which a loaded box stretches towards a second; the start is silence the watchdog counts. On one CPU shared with
  // 16 busy loops the longest gap, start included, was 209 ms, so stallMs leaves room for a whole-VM pause of more
  // than a second too.
  const stallMs = 2000;
  const everyMs = 50;
  const writes = (2 * stallMs + 500) / everyMs;
  const script = `i=0; while [ $i -lt ${writes} ]; do printf ' ' >&2; sleep ${everyMs / 1000}; i=$((i + 1)); done; exit 3`;
  let stalls = 0;
  const start = Date.now();
  const result = await install({ command: 'sh', args: ['-c', script], stallMs, onStall: async () => stalls++ });
  assert.ok(Date.now() - start > 2 * stallMs, 'the install ended before two stall checks, so it proves no timer reset');
  assert.deepEqual(result, { code: 3 });
  assert.equal(stalls, 0);
});

test('installOnce reports a command that cannot start as exit 1', { timeout: 15_000 }, async () => {
  const result = await install({
    command: join(tmp(), 'no-such-pnpm'),
    args: [],
    // Far past any start-up delay: this install ends on its own, so a stall check never fires and costs nothing.
    stallMs: 60_000,
    onStall: async () => {},
  });
  assert.deepEqual(result, { code: 1 });
});

/**
 * The pid in `file`, once its writer has written it whole: on a loaded box that can take longer than a stallMs, and the
 * file exists, empty, before the write.
 */
async function pidFrom(file) {
  const pid = () => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0);
  assert.ok(await until(() => pid() > 0), `${file} never held a pid`);
  return pid();
}

/**
 * A silent install whose grandchild stands in for the stuck tsc under pnpm. `parentSetup` runs before the pid file is
 * written, so a test that acts once the file exists finds the install's signal handlers already set.
 */
const SILENT_TREE = (pidFile, parentSetup, stdio = 'ignore') =>
  "const { spawn } = await import('node:child_process'); const { writeFileSync } = await import('node:fs');" +
  `${parentSetup} const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: '${stdio}' });` +
  `writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`;

test('installOnce diagnoses, then kills the whole group of, an install that goes silent', { timeout: 30_000 }, async () => {
  const pidFile = join(tmp(), 'grandchild');
  let grandchild;
  try {
    const seen = [];
    const result = await install({
      command: node,
      args: ['--input-type=module', '-e', SILENT_TREE(pidFile, 'setInterval(() => {}, 1000);')],
      stallMs: 500,
      onStall: async (pid) => {
        grandchild = await pidFrom(pidFile);
        seen.push(pid);
        throw new Error('a failing diagnosis must still end in the kill');
      },
    });
    assert.deepEqual(result, { stalled: true });
    assert.equal(seen.length, 1);
    assert.equal(await until(() => gone(grandchild)), true, 'the grandchild outlived the kill');
  } finally {
    if (grandchild) kill(grandchild);
  }
});

test('installOnce keeps the exit code of an install that ends during the diagnosis', { timeout: 45_000 }, async () => {
  const pidFile = join(tmp(), 'grandchild');
  let grandchild;
  try {
    // pnpm exits 0 while the diagnosis runs, but a grandchild still holds the output pipe.
    const script = SILENT_TREE(pidFile, "process.on('SIGUSR2', () => process.exit(0)); setInterval(() => {}, 1000);", 'inherit');
    let child;
    let failure;
    const result = await install({
      command: node,
      args: ['--input-type=module', '-e', script],
      stallMs: 500,
      onSpawn: (c) => {
        spawned.push(c.pid);
        child = c;
      },
      onStall: async (pid) => {
        grandchild = await pidFrom(pidFile);
        const exited = new Promise((r) => child.once('exit', r));
        process.kill(pid, 'SIGUSR2');
        // The diagnosis ends once the install has exited, however long a loaded box takes to run its handler.
        await within(exited, 'the install did not exit on SIGUSR2').catch((err) => {
          failure = err;
          throw err;
        });
      },
    });
    assert.deepEqual(result, { code: 0 }, failure?.message);
    assert.equal(await until(() => gone(grandchild)), true, 'the grandchild outlived the kill');
  } finally {
    if (grandchild) kill(grandchild);
  }
});

test('installOnce gives a signal-killed install the shell exit code', { timeout: 15_000 }, async () => {
  const result = await install({
    command: node,
    args: ['-e', "process.kill(process.pid, 'SIGKILL')"],
    // Far past a loaded box's node start-up: the install ends on its own, so this costs nothing.
    stallMs: 60_000,
    onStall: async () => {},
  });
  assert.deepEqual(result, { code: 137 });
});

// Limits: the line 10 s, the inspector 3 × 30 s; 100 s in all.
test('inspectorStack prints the JavaScript a busy node is running', { skip: !hasProc, timeout: 120_000 }, async () => {
  const busy = spawn(node, ['--inspect-port=0', '-e', `process.stdout.write('spinning\\n'); ${SPIN}`], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    // Its own code runs only after node has set its SIGUSR1 handler, and the line comes just before the loop.
    await within(lineFrom(busy.stdout, 'spinning'), 'the busy node never started its loop');
    assert.deepEqual(listeningPorts(busy.pid), []);
    const lines = await inspectorStack(busy.pid, { timeoutMs: INSPECT_MS });
    assert.equal(lines[0], `inspector pid=${busy.pid}:`, lines.join('\n'));
    assert.match(lines[1], /^ {2}js at spinInTheRegexScanner \(.*:1:\d+\)$/);
  } finally {
    busy.kill('SIGKILL');
  }
});

test('a cancelled wrapper takes the install it started with it', { timeout: 60_000 }, async () => {
  const bin = tmp();
  const pidFile = join(bin, 'pnpm.pid');
  const childFile = join(bin, 'child.pid');
  // A fake pnpm with a child, as the real one has: forwarding the cancel to the pid alone would leave the child.
  writeFileSync(
    join(bin, 'pnpm'),
    `#!/bin/sh\necho $$ > ${JSON.stringify(pidFile)}\nsleep 60 &\necho $! > ${JSON.stringify(childFile)}\necho started\nwait\n`,
    { mode: 0o755 },
  );
  const wrapper = spawn(node, [join(import.meta.dirname, 'ci-install.mjs')], {
    env: { ...process.env, RUNNER_TEMP: scratch, PATH: `${bin}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let pnpm;
  let child;
  try {
    await within(lineFrom(wrapper.stdout, 'started'), 'the wrapper never started the fake pnpm');
    pnpm = Number(readFileSync(pidFile, 'utf8'));
    child = Number(readFileSync(childFile, 'utf8'));
    wrapper.kill('SIGTERM');
    const [code] = await within(
      new Promise((resolve) => wrapper.on('close', (...end) => resolve(end))),
      'the cancelled wrapper did not exit',
    );
    assert.equal(code, 143);
    assert.equal(await until(() => gone(pnpm)), true, 'the install outlived its cancelled wrapper');
    assert.equal(await until(() => gone(child)), true, "the install's child outlived its cancelled wrapper");
  } finally {
    wrapper.kill('SIGKILL');
    if (pnpm) kill(pnpm);
    if (child) kill(child);
  }
});

/**
 * A fake pnpm for diagnose: a node with the diagnostic flags that starts `children`. Each child is `[name, code, env,
 * extra NODE_OPTIONS]`; it inherits the diagnostic flags unless `env` sets NODE_OPTIONS. Each child writes its own pid
 * as the first thing its code does, which node runs only after it has set its SIGUSR1 and report handlers, so a
 * written pid is a child ready to diagnose.
 */
async function fakeInstall(children) {
  const dir = tmp();
  const reportDir = join(dir, 'reports');
  mkdirSync(reportDir);
  const script =
    "const { spawn } = require('node:child_process'); const { writeFileSync } = require('node:fs');" +
    `for (const [name, code, env = {}, extra = ''] of ${JSON.stringify(children)}) {` +
    "  const NODE_OPTIONS = env.NODE_OPTIONS ?? [process.env.NODE_OPTIONS, extra].filter(Boolean).join(' ');" +
    `  const ready = "require('node:fs').writeFileSync(" + JSON.stringify(${JSON.stringify(dir)} + '/' + name) + ', String(process.pid));';` +
    "  spawn(process.execPath, ['-e', ready + code], { stdio: 'ignore', env: { ...process.env, ...env, NODE_OPTIONS } }); }" +
    'setInterval(() => {}, 1000);';
  const root = spawn(node, ['-e', script], {
    stdio: 'ignore',
    detached: true,
    env: { ...process.env, NODE_OPTIONS: diagnosticNodeOptions('', reportDir) },
  });
  spawned.push(root.pid);
  const pids = {};
  for (const [name] of children) pids[name] = await pidFrom(join(dir, name));
  // The root writes no pid; its report handler is set once it catches SIGUSR2.
  assert.ok(await until(() => catches(root.pid, 'SIGUSR2')), 'the fake pnpm never caught SIGUSR2');
  return { dir, reportDir, root: root.pid, pids };
}

// Limits: three pids and the root's handler 4 × 10 s, the report wait 2 s, the inspector 3 × 30 s; 132 s in all.
test(
  'diagnose prints the JavaScript a computing node runs, says when one cannot be inspected, and when one is gone',
  { skip: !hasProc, timeout: 150_000 },
  async () => {
    const { reportDir, root, pids } = await fakeInstall([
      ['busy', SPIN],
      ['uninspectable', SPIN, {}, '--disable-sigusr1'],
      ['vanishing', SPIN],
    ]);
    const lines = [];
    // The vanishing node dies right after it is asked for a report, as a crashing tsc would: during the wait, however
    // long a loaded box takes to get there.
    const send = process.kill;
    process.kill = (pid, signal) => {
      send(pid, signal);
      if (pid === pids.vanishing && signal === 'SIGUSR2') send(pid, 'SIGKILL');
      return true;
    };
    try {
      // The report wait is far past a loaded box's report (84 ms at most, one CPU shared with 16 busy loops); the
      // inspector limits are INSPECT_MS's.
      await diagnose(root, reportDir, { log: (line) => lines.push(line), waitMs: 2000, inspectMs: INSPECT_MS });
    } finally {
      process.kill = send;
    }
    const out = lines.join('\n');
    assert.match(out, new RegExp(`report pid=${pids.busy}: none written; its JavaScript thread is busy or blocked`));
    assert.match(out, new RegExp(`pid=${pids.busy} node\\S*: computing`), out);
    assert.match(out, new RegExp(`inspector pid=${pids.busy}:\\n {2}js at spinInTheRegexScanner `), out);
    assert.match(out, new RegExp(`pid=${pids.uninspectable} node\\S*: computing`), out);
    assert.match(out, new RegExp(`inspector pid=${pids.uninspectable}: not opened; it does not catch SIGUSR1`), out);
    assert.match(out, new RegExp(`report pid=${pids.vanishing}: none written; the process is gone`), out);
    assert.match(out, new RegExp(`pid=${pids.vanishing} node\\S*: gone`), out);
  },
);

test(
  'diagnose names what a blocked node waits on, reports an idle one, and leaves one without the flags unsignalled',
  { skip: !hasProc, timeout: 60_000 },
  async () => {
    const fifo = join(tmp(), 'fifo');
    spawnSync('mkfifo', [fifo]);
    const { reportDir, root, pids } = await fakeInstall([
      // tsc reads its files synchronously: a read that never returns blocks the thread without using CPU. Opening
      // the FIFO for reading and writing returns at once, so the thread waits in read() with the FIFO open.
      ['blocked', `const fs = require('node:fs'); fs.readSync(fs.openSync(${JSON.stringify(fifo)}, 'r+'), Buffer.alloc(1))`],
      ['noflags', 'setInterval(() => {}, 1000)', { NODE_OPTIONS: '' }],
    ]);
    const lines = [];
    await diagnose(root, reportDir, { log: (line) => lines.push(line), waitMs: 2000 });
    const out = lines.join('\n');
    assert.match(out, new RegExp(`report pid=${root} cmd=`), out);
    assert.match(out, new RegExp(`report pid=${pids.blocked}: none written; its JavaScript thread is busy or blocked`));
    assert.match(out, new RegExp(`pid=${pids.blocked} node\\S*: waiting \\(\\+\\d+ CPU ticks, state=S\\) wchan=\\w+ syscall=\\d+`), out);
    assert.match(out, new RegExp(` \\d+->${fifo}( |$)`, 'm'), out);
    assert.match(out, new RegExp(`report pid=${pids.noflags}: not asked; it does not catch SIGUSR2`));
    assert.match(out, /no node process was computing/);
    assert.equal(gone(pids.noflags), false, 'the diagnosis ended a node that does not catch SIGUSR2');
  },
);

// Limits: the mocked loop has no real-time limit; each run is 200 steps of 50 ms mocked time at most.
test('diagnose judges CPU time against the window it waited, which is 5 s by default', { timeout: 60_000 }, async (t) => {
  // A fake /proc with one node, asleep at both looks, that catches neither signal, so nothing is sent to its pid.
  const proc = tmp();
  const dir = join(proc, '4242');
  mkdirSync(dir);
  const stat = (utime) => `4242 (node) S 1 0 0 0 -1 0 0 0 0 0 ${utime} 1 0`;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** diagnose's output when the node gains `gained` ticks between the two looks. */
  const run = async (gained, options = {}) => {
    writeFileSync(join(dir, 'stat'), stat(10));
    const lines = [];
    let looked = false;
    const log = (line) => {
      lines.push(line);
      // The first look is printed before the wait; CPU time gained after it is what the second look sees.
      if (!looked && line === '::endgroup::') {
        looked = true;
        writeFileSync(join(dir, 'stat'), stat(10 + gained));
      }
    };
    let done = false;
    const diagnosis = diagnose(4242, tmp(), { proc, ...options, log }).then(() => (done = true));
    // 50 ms steps up to 10 s of mocked time; each step lets the woken code run before the next.
    for (let step = 0; step < 200 && !done; step++) {
      t.mock.timers.tick(50);
      await new Promise((r) => setImmediate(r));
    }
    assert.ok(done, 'diagnose did not end within 10 s of mocked time');
    await diagnosis;
    return lines.join('\n');
  };
  // 45 ticks in 2 s is over a fifth of one CPU (40 ticks); against the 5 s default's 100 it would read as waiting.
  const short = await run(45, { waitMs: 2000 });
  assert.match(short, /pid=4242 node: computing \(\+45 CPU ticks, state=S\)/, short);
  assert.match(short, /inspector pid=4242: not opened; it does not catch SIGUSR1/, short);
  // By default diagnose waits 5 s, so the threshold stays at 100 ticks: 45 is waiting and 100 is computing.
  const byDefault = await run(45);
  assert.match(byDefault, /the same processes 5 s later/, byDefault);
  assert.match(byDefault, /pid=4242 node: waiting \(\+45 CPU ticks, state=S\)/, byDefault);
  const full = await run(100);
  assert.match(full, /pid=4242 node: computing \(\+100 CPU ticks, state=S\)/, full);
});

// Limits: the trap line 10 s; the mocked loop has no real-time limit and took up to 13.7 s with 32 busy loops.
test('each inspector wait runs to its limit and names it: inspectMs, its 5 s default, and the inspectorStack default', { timeout: 60_000 }, async (t) => {
  // A shell that catches SIGUSR1 but never opens an inspector port, so every wait on it runs to its limit. The limits
  // run on a mocked clock, so the two 5 s defaults cost milliseconds; the signals, /proc and the shell stay real.
  const sh = spawn('sh', ['-c', 'trap : USR1; echo ready; while :; do sleep 1; done'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    detached: true,
  });
  spawned.push(sh.pid);
  await within(lineFrom(sh.stdout, 'ready'), 'the shell never set its trap');
  const stat = (utime) => `${sh.pid} (node) R 1 0 0 0 -1 0 0 0 0 0 ${utime} 1 0`;
  const usr1 = (1n << BigInt(constants.signals.SIGUSR1 - 1)).toString(16).padStart(16, '0');
  /** diagnose on a fake /proc that lists the shell as a node catching SIGUSR1 (not SIGUSR2) and computing. */
  const run = async (options) => {
    const proc = tmp();
    const dir = join(proc, String(sh.pid));
    mkdirSync(dir);
    writeFileSync(join(dir, 'stat'), stat(10));
    writeFileSync(join(dir, 'status'), `SigCgt:\t${usr1}\n`);
    const lines = [];
    let looked = false;
    const log = (line) => {
      lines.push(line);
      // The first look is printed before the wait; CPU time gained after it is what the second look sees.
      if (!looked && line === '::endgroup::') {
        looked = true;
        writeFileSync(join(dir, 'stat'), stat(50));
      }
    };
    await diagnose(sh.pid, tmp(), { proc, waitMs: 300, ...options, log });
    return lines.join('\n');
  };
  // The test's own mock: the runner undoes it when the test ends, however it ends, so no later test runs on it.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let results;
  const all = Promise.all([run({ inspectMs: 1 }), run({}), inspectorStack(sh.pid)]).then((r) => (results = r));
  // 50 ms steps up to 60 s of mocked time; each step lets the woken code run before the next.
  for (let step = 0; step < 1200 && !results; step++) {
    t.mock.timers.tick(50);
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(results, 'the inspector waits did not end within 60 s of mocked time');
  await all;
  const [limited, byDefault, direct] = results;
  assert.match(limited, new RegExp(`pid=${sh.pid} node: computing \\(\\+40 CPU ticks, state=R\\)`), limited);
  assert.match(limited, new RegExp(`inspector pid=${sh.pid}: no inspector port opened within 1 ms`), limited);
  assert.match(byDefault, new RegExp(`inspector pid=${sh.pid}: no inspector port opened within 5000 ms`), byDefault);
  assert.deepEqual(direct, [`inspector pid=${sh.pid}: no inspector port opened within 5000 ms`]);
});
