/**
 * Unit coverage for what `run-frontend-modes` reads out of a server's log, and
 * for the environment its servers and builds run in (gco-devkit#552).
 *
 * The package name is on one line only, `dependency optimized: <pkg>` (Vite 8);
 * `optimized dependencies changed. reloading` and `program reload` carry none.
 * A marker set without it logs that a reload happened and not what caused it.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCommand } from './exec.js';
import { isTestRunnerEnv, optimizedDependencies, RELOAD_MARKERS, serveAndFetch } from './website-serve.js';

// A first `astro dev` after `pnpm mode:ssr`, before the SSR include named the
// polyfill: plain lines, then the same run's JSON lines under `CI=1`.
const PLAIN = [
  '08:25:04 [vite] Re-optimizing dependencies because lockfile has changed',
  '08:25:05 [vite] dependency optimized: @inlang/paraglide-js/urlpattern-polyfill',
  '08:25:05 [vite] optimized dependencies changed. reloading',
  '08:25:05 [vite] [vite] program reload',
].join('\n');
const JSON_LINES = [
  '{"message":"dependency optimized: @inlang/paraglide-js/urlpattern-polyfill","label":"vite","level":"info"}',
  '{"message":"optimized dependencies changed. reloading","label":"vite","level":"info"}',
].join('\n');

describe('optimizedDependencies', () => {
  it('names the package from a plain and from a JSON log line', () => {
    expect(optimizedDependencies(PLAIN)).toEqual(['@inlang/paraglide-js/urlpattern-polyfill']);
    expect(optimizedDependencies(JSON_LINES)).toEqual(['@inlang/paraglide-js/urlpattern-polyfill']);
  });

  it('splits the plural line into its packages', () => {
    expect(optimizedDependencies('[vite] new dependencies optimized: astro-seo, react-dom/client\n')).toEqual([
      'astro-seo',
      'react-dom/client',
    ]);
  });

  it('reads nothing from a start that optimized nothing', () => {
    expect(optimizedDependencies('08:12:27 [vite] Forced re-optimization of dependencies\n')).toEqual([]);
  });
});

describe('RELOAD_MARKERS', () => {
  it('matches the line that names the package', () => {
    expect(PLAIN.split('\n').filter((line) => RELOAD_MARKERS.test(line))).toHaveLength(3);
  });
});

describe('the test runner environment is not the servers’ environment', () => {
  it('names vitest’s variables and nothing a user shell sets', () => {
    for (const name of ['VITEST', 'VITEST_WORKER_ID', 'TEST', 'NODE_ENV', 'DEV', 'PROD', 'SSR', 'MODE', 'BASE_URL']) {
      expect(isTestRunnerEnv(name), name).toBe(true);
    }
    for (const name of ['PATH', 'HOME', 'CI', 'NPM_CONFIG_USERCONFIG', 'TESTING']) {
      expect(isTestRunnerEnv(name), name).toBe(false);
    }
  });

  it('runCommand drops what unsetEnv names and keeps the rest', async () => {
    // This worker has `VITEST` and `TEST` set by vitest itself.
    expect(process.env['VITEST']).toBeTruthy();
    const result = await runCommand('sh', ['-c', 'echo "[${VITEST-unset}] [${TEST-unset}] [${KEEP}]"'], {
      cwd: process.cwd(),
      env: { KEEP: 'kept' },
      unsetEnv: isTestRunnerEnv,
    });
    expect(result.output.trim()).toBe('[unset] [unset] [kept]');
  });
});

// Asks, then reports how long its stdin took to end, timed from the prompt.
const PROMPTING_SERVER = [
  "process.stdout.write('Continue? ');",
  'const asked = performance.now();',
  "process.stdin.on('data', () => {});",
  "process.stdin.on('end', () => {",
  '  const waited = Math.round(performance.now() - asked);',
  '  process.stderr.write(`server prompt got no input; waited ${waited} ms at the prompt\\n`);',
  '  process.exit(3);',
  '});',
].join('\n');

describe('serveAndFetch gives its server no stdin (gco-devkit#1272)', () => {
  // A server that stops at a prompt must exit with its own message, not hold
  // the row to its ready timeout. The wait is timed from the prompt, so
  // `pnpm exec` and Node start-up on a loaded runner do not count
  // (gco-devkit#1414). A stdin that stays open never ends, so the message is
  // missing; one ended late shows as the wait. The ready timeout is far above
  // the bound, so neither shows as a vitest timeout.
  it('a server that prompts exits at once with its own message', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gco-serve-stdin-'));
    try {
      await writeFile(path.join(dir, 'package.json'), '{"name":"serve-stdin","private":true}\n');
      const result = await serveAndFetch({
        cwd: dir,
        args: () => ['node', '-e', PROMPTING_SERVER],
        paths: ['/'],
        readyTimeoutMs: 15_000,
      });

      expect(result.started).toBe(false);
      const waited = /server prompt got no input; waited (\d+) ms at the prompt/.exec(result.output)?.[1];
      expect(waited, result.output).toBeDefined();
      expect(Number(waited), `waited ${waited} ms at the prompt`).toBeLessThan(5_000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
