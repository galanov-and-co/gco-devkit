/**
 * The `go` stand-in the scaffolder project puts first on PATH (vitest.config.ts, gco-devkit#919): it must be the `go`
 * every scaffold of this suite reaches, it must stand in for `go mod tidy` alone, and every other command must reach
 * the real go.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const STAND_IN_DIR = path.join(import.meta.dirname, '..', 'test-support', 'go-stand-in');
const STAND_IN = path.join(STAND_IN_DIR, 'go');

/** PATH as it would be without the stand-in: what the stand-in hands every command but `go mod tidy` to. */
const REAL_PATH = (process.env['PATH'] ?? '')
  .split(path.delimiter)
  .filter((entry) => entry !== STAND_IN_DIR)
  .join(path.delimiter);

/**
 * How long one `go` call here may take. Each answers in well under a second, offline; a stand-in that reaches itself
 * again never answers, and a synchronous spawn would block the worker past vitest's own timeout.
 */
const SPAWN_TIMEOUT = 30_000;

/** `go <args>` through `sh`, as a scaffold's execFile and a Makefile's `$(shell go …)` resolve it. */
function go(args: string[], { cwd, pathValue, env = {} }: { cwd: string; pathValue: string; env?: Record<string, string> }) {
  const result = spawnSync('sh', ['-c', 'go "$@"', 'sh', ...args], {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, ...env, PATH: pathValue },
    timeout: SPAWN_TIMEOUT,
    killSignal: 'SIGKILL',
  });
  expect(
    result.error,
    `\`go ${args.join(' ')}\` did not finish in ${SPAWN_TIMEOUT} ms: a stand-in that runs itself again loops`,
  ).toBeUndefined();
  return { status: result.status, stdout: result.stdout };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cga-go-stand-in-'));
  writeFileSync(path.join(dir, 'go.mod'), 'module example.com/standin\n\ngo 1.26\n\nrequire github.com/google/uuid v1.6.0\n');
  // Two packages, one importing the other, whose import has no go.sum entry. As with a scaffolded service whose tidy
  // the stand-in skipped, the real `go list ./...` exits 1 at once, offline, with the missing entry on stderr, and
  // still lists both packages on stdout; a stand-in that ran no real go would print nothing.
  writeFileSync(path.join(dir, 'main.go'), 'package main\n\nimport "example.com/standin/sub"\n\nfunc main() { sub.Use() }\n');
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(
    path.join(dir, 'sub', 'sub.go'),
    'package sub\n\nimport "github.com/google/uuid"\n\n// Use uses uuid.\nfunc Use() { _ = uuid.New() }\n',
  );
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the go stand-in', () => {
  it('is the go this suite finds first on PATH', () => {
    const resolved = spawnSync('sh', ['-c', 'command -v go'], { encoding: 'utf-8', timeout: SPAWN_TIMEOUT });
    expect(resolved.error, `\`command -v go\` did not finish in ${SPAWN_TIMEOUT} ms`).toBeUndefined();
    expect(resolved.stdout.trim()).toBe(STAND_IN);
  });

  it('runs `go mod tidy` as a no-op that writes nothing and logs the directory it ran in', () => {
    const log = path.join(dir, '..', `${path.basename(dir)}.tidy.log`);
    try {
      const before = readdirSync(dir);
      const goMod = readFileSync(path.join(dir, 'go.mod'), 'utf-8');

      const result = go(['mod', 'tidy'], { cwd: dir, pathValue: process.env['PATH'] ?? '', env: { GCO_GO_MOD_TIDY_LOG: log } });

      expect(result).toEqual({ status: 0, stdout: '' });
      expect(readdirSync(dir)).toEqual(before);
      expect(readFileSync(path.join(dir, 'go.mod'), 'utf-8')).toBe(goMod);
      expect(readFileSync(log, 'utf-8')).toBe(`${realpathSync(dir)}\n`);
    } finally {
      rmSync(log, { force: true });
    }
  });

  it('finds the real go for version, which names a Go release', () => {
    expect(go(['version'], { cwd: dir, pathValue: process.env['PATH'] ?? '' }).stdout).toMatch(/^go version go\d/);
  });

  it.each([
    ['version', ['version']],
    ['`go mod` with no subcommand', ['mod']],
    ['`go mod tidy` with a further argument', ['mod', 'tidy', '-e', '-x', '-mod=nonsense']],
    ['go list, which the generated Makefile runs', ['list', './...']],
  ])('hands %s to the real go, which answers as it does without the stand-in', (_name, args) => {
    const viaStandIn = go(args, { cwd: dir, pathValue: process.env['PATH'] ?? '' });
    const direct = go(args, { cwd: dir, pathValue: REAL_PATH });
    // With no real go both sides are sh's 127 and agree vacuously; CI's Build & Test sets Go up (devkit-ci.yml).
    expect(direct.status, 'no real go on PATH, so the stand-in cannot be shown to hand anything to it').not.toBe(127);
    expect(viaStandIn).toEqual(direct);
    // Each of these is a command the real go refuses or answers with output, so a stand-in that only exits 0 differs.
    expect(direct).not.toEqual({ status: 0, stdout: '' });
  });
});
