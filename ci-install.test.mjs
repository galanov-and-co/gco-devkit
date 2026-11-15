import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import {
  ATTEMPTS,
  busyPids,
  diagnosticNodeOptions,
  formatFrame,
  inspectorStack,
  installOnce,
  installWithRetry,
  listeningPorts,
  nodeModulesDirs,
  parseStat,
  processTree,
  removeNodeModules,
  seconds,
  summariseReport,
} from './ci-install.mjs';

const node = process.execPath;
const hasProc = existsSync('/proc/self/stat');
const tmp = () => mkdtempSync(join(tmpdir(), 'ci-install-'));
/** Dead: no such process, or a zombie no init has reaped yet (a container whose pid 1 is this test). */
const gone = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return err.code === 'ESRCH';
  }
  return hasProc && parseStat(readFileSync(`/proc/${pid}/stat`, 'utf8')).state === 'Z';
};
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

test('busyPids names the processes that used a second of CPU, not one woken by a timer, and none that ended', () => {
  const before = [
    { pid: 1, utime: 10, stime: 1 },
    { pid: 2, utime: 10, stime: 1 },
    { pid: 3, utime: 10, stime: 1 },
  ];
  const after = [
    { pid: 1, utime: 12, stime: 1 },
    { pid: 2, utime: 450, stime: 1 },
    { pid: 4, utime: 999, stime: 0 },
  ];
  assert.deepEqual(busyPids(before, after), [2]);
  assert.deepEqual(busyPids(before, after, 2), [1, 2]);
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

test('installOnce passes through the exit code of an install that keeps writing', { timeout: 15_000 }, async () => {
  const script = 'for (let i = 0; i < 3; i++) { process.stderr.write(" "); await new Promise((r) => setTimeout(r, 300)); } process.exit(3)';
  let stalls = 0;
  const result = await install({
    command: node,
    args: ['--input-type=module', '-e', script],
    stallMs: 700,
    onStall: async () => stalls++,
  });
  assert.deepEqual(result, { code: 3 });
  assert.equal(stalls, 0);
});

test('installOnce reports a command that cannot start as exit 1', { timeout: 15_000 }, async () => {
  const result = await install({
    command: join(tmp(), 'no-such-pnpm'),
    args: [],
    stallMs: 1000,
    onStall: async () => {},
  });
  assert.deepEqual(result, { code: 1 });
});

/** A silent install whose grandchild stands in for the stuck tsc under pnpm. */
const SILENT_TREE = (pidFile, parentEnd) =>
  "const { spawn } = await import('node:child_process'); const { writeFileSync } = await import('node:fs');" +
  "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });" +
  `writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); ${parentEnd}`;

test('installOnce diagnoses, then kills the whole group of, an install that goes silent', { timeout: 15_000 }, async () => {
  const pidFile = join(tmp(), 'grandchild');
  let grandchild;
  try {
    const seen = [];
    const result = await install({
      command: node,
      args: ['--input-type=module', '-e', SILENT_TREE(pidFile, 'setInterval(() => {}, 1000);')],
      stallMs: 500,
      onStall: async (pid) => {
        grandchild = Number(readFileSync(pidFile, 'utf8'));
        seen.push(pid);
        throw new Error('a failing diagnosis must still end in the kill');
      },
    });
    assert.deepEqual(result, { stalled: true });
    assert.equal(seen.length, 1);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(gone(grandchild), true, 'the grandchild outlived the kill');
  } finally {
    if (grandchild) kill(grandchild);
  }
});

test('installOnce keeps the exit code of an install that ends during the diagnosis', { timeout: 15_000 }, async () => {
  const pidFile = join(tmp(), 'grandchild');
  let grandchild;
  try {
    // pnpm exits 0 while the diagnosis runs, but a grandchild still holds the output pipe.
    const script = SILENT_TREE(pidFile, "process.on('SIGUSR2', () => process.exit(0)); setInterval(() => {}, 1000);");
    const result = await install({
      command: node,
      args: ['--input-type=module', '-e', script],
      stallMs: 500,
      onStall: async (pid) => {
        grandchild = Number(readFileSync(pidFile, 'utf8'));
        process.kill(pid, 'SIGUSR2');
        await new Promise((r) => setTimeout(r, 500));
      },
    });
    assert.deepEqual(result, { code: 0 });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(gone(grandchild), true, 'the grandchild outlived the kill');
  } finally {
    if (grandchild) kill(grandchild);
  }
});

test('installOnce gives a signal-killed install the shell exit code', { timeout: 15_000 }, async () => {
  const result = await install({
    command: node,
    args: ['-e', "process.kill(process.pid, 'SIGKILL')"],
    stallMs: 5000,
    onStall: async () => {},
  });
  assert.deepEqual(result, { code: 137 });
});

test('inspectorStack prints the JavaScript a busy node is running', { skip: !hasProc, timeout: 30_000 }, async () => {
  const busy = spawn(node, ['--inspect-port=0', '-e', 'function spinInTheRegexScanner() { for (;;) {} } spinInTheRegexScanner()'], {
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(listeningPorts(busy.pid), []);
    const lines = await inspectorStack(busy.pid);
    assert.equal(lines[0], `inspector pid=${busy.pid}:`, lines.join('\n'));
    assert.match(lines[1], /^ {2}js at spinInTheRegexScanner \(.*:1:\d+\)$/);
  } finally {
    busy.kill('SIGKILL');
  }
});

test('a cancelled wrapper takes the install it started with it', { timeout: 15_000 }, async () => {
  const bin = tmp();
  const pidFile = join(bin, 'pnpm.pid');
  writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\necho $$ > ${JSON.stringify(pidFile)}\necho started\nexec sleep 60\n`, {
    mode: 0o755,
  });
  const wrapper = spawn(node, [join(import.meta.dirname, 'ci-install.mjs')], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let pnpm;
  try {
    await new Promise((resolve) => wrapper.stdout.on('data', (chunk) => String(chunk).includes('started') && resolve()));
    pnpm = Number(readFileSync(pidFile, 'utf8'));
    wrapper.kill('SIGTERM');
    const [code] = await new Promise((resolve) => wrapper.on('close', (...end) => resolve(end)));
    assert.equal(code, 143);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(gone(pnpm), true, 'the install outlived its cancelled wrapper');
  } finally {
    wrapper.kill('SIGKILL');
    if (pnpm) kill(pnpm);
  }
});
