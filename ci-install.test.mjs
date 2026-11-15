import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  installOnce,
  nodeModulesDirs,
  parseStat,
  processTree,
  reportNodeOptions,
  seconds,
  summariseReport,
} from './ci-install.mjs';

test('seconds takes a positive whole number, or the fallback when unset', () => {
  assert.equal(seconds(undefined, 300), 300);
  assert.equal(seconds('', 300), 300);
  assert.equal(seconds('45', 300), 45);
  for (const bad of ['0', '-5', '1.5', '5m', ' 5'])
    assert.throws(() => seconds(bad, 300), /positive whole number/);
});

test('reportNodeOptions keeps existing options and adds the report flags', () => {
  assert.equal(reportNodeOptions(undefined, '/r'), '--report-on-signal --report-directory=/r');
  assert.equal(
    reportNodeOptions('--max-old-space-size=4096', '/r'),
    '--max-old-space-size=4096 --report-on-signal --report-directory=/r',
  );
});

test('parseStat reads past a command name holding spaces and parentheses', () => {
  const line = '4242 (node (tsc) x) S 4200 4242 4242 0 -1 4194560 100 0 0 0 731 52 0 0 20 0 11 0';
  assert.deepEqual(parseStat(line), {
    comm: 'node (tsc) x',
    state: 'S',
    ppid: 4200,
    utime: 731,
    stime: 52,
  });
});

test('processTree lists the root, then each process below it, and nothing else', () => {
  const proc = mkdtempSync(join(tmpdir(), 'ci-install-proc-'));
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
    processTree(10, proc).map((p) => [p.pid, p.comm, p.utime]),
    [
      [10, 'node', 5],
      [11, 'sh', 5],
      [12, 'node', 5],
    ],
  );
  assert.deepEqual(processTree(10, join(proc, 'absent')), []);
});

test('summariseReport names the process, its stacks and its active handles', () => {
  const lines = summariseReport({
    header: { processId: 7, commandLine: ['node', 'tsc'] },
    javascriptStack: { stack: ['  at scan (parser.js:1:1)'] },
    nativeStack: [{ symbol: 'uv_run' }],
    libuv: [
      { type: 'pipe', is_active: true },
      { type: 'timer', is_active: false },
    ],
  });
  assert.deepEqual(lines, [
    'report pid=7 cmd=node tsc',
    '  js at scan (parser.js:1:1)',
    '  native uv_run',
    '  active libuv handles: pipe',
  ]);
});

test('nodeModulesDirs lists the root and every workspace package', () => {
  const root = mkdtempSync(join(tmpdir(), 'ci-install-'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "tools/*"\n  - docs\n');
  mkdirSync(join(root, 'tools', 'a'), { recursive: true });
  mkdirSync(join(root, 'tools', 'b'), { recursive: true });
  assert.deepEqual(nodeModulesDirs(root).sort(), [
    join(root, 'docs', 'node_modules'),
    join(root, 'node_modules'),
    join(root, 'tools', 'a', 'node_modules'),
    join(root, 'tools', 'b', 'node_modules'),
  ]);
});

const node = process.execPath;

test('installOnce passes through the exit code of an install that keeps writing', async () => {
  const script =
    'for (let i = 0; i < 3; i++) { process.stderr.write(" "); await new Promise((r) => setTimeout(r, 300)); } process.exit(3)';
  let stalls = 0;
  const result = await installOnce({
    command: node,
    args: ['--input-type=module', '-e', script],
    cwd: process.cwd(),
    env: process.env,
    stallMs: 700,
    onStall: async () => stalls++,
  });
  assert.equal(result, 3);
  assert.equal(stalls, 0);
});

test('installOnce diagnoses, then kills the whole group of, an install that goes silent', async () => {
  // The silent grandchild stands in for the stuck tsc under pnpm; it must die with the group.
  const pidFile = join(mkdtempSync(join(tmpdir(), 'ci-install-')), 'grandchild');
  const script =
    "const { spawn } = await import('node:child_process'); const { writeFileSync } = await import('node:fs');" +
    "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });" +
    `writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`;
  const seen = [];
  const started = Date.now();
  const result = await installOnce({
    command: node,
    args: ['--input-type=module', '-e', script],
    cwd: process.cwd(),
    env: process.env,
    stallMs: 500,
    onStall: async (pid, silentS) => seen.push({ pid, silentS }),
  });
  assert.equal(result, 'stalled');
  assert.equal(seen.length, 1);
  assert.ok(Date.now() - started < 10_000);
  const grandchild = Number(readFileSync(pidFile, 'utf8'));
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(grandchild, 0), { code: 'ESRCH' });
});
