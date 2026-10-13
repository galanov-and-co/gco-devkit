// What the two packages cost a Worker: a fixture Worker importing `@galanov-and-co/agent` and this package, built as
// Wrangler builds one for upload (`wrangler deploy --dry-run`), so each name resolves to its edge build under the
// `workerd` condition. The test reads each built `dist/`, as a consumer's bundler does, and measures whatever it holds: run alone after a
// change to `src/`, it measures the build before the change. `pnpm test` does not build; `pnpm quality:local` does,
// and so does `pnpm build && pnpm exec vitest run tests/workers/bundle.integration.test.ts --coverage.enabled=false`.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

const PACKAGE = path.join(import.meta.dirname, '../..');
const KIB = 1024;
/**
 * The Worker's script, gzipped: 471.06 KiB as measured here, on `pi-durable` 1.0.3 with `openai` 7.19.0, unminified
 * as Wrangler 4.124.0 builds by default, with fal's media provider in the edge registry, `image()` and `imageTools`.
 */
const MEASURED_BYTES = 482_370;
/** The budget: the measured size and a tenth more, and never over the half mebibyte the README states. */
const BUDGET_BYTES = Math.min(Math.ceil(MEASURED_BYTES * 1.1), 512 * KIB);

const out = mkdtempSync(path.join(tmpdir(), 'agent-bundle-test-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('the fixture Workerâs bundle', () => {
  it('holds the edge build and stays under the budget', () => {
    const metafile = path.join(out, 'meta.json');
    execFileSync(
      path.join(PACKAGE, 'node_modules', '.bin', 'wrangler'),
      [
        'deploy',
        '--dry-run',
        '--config',
        'tests/workers/bundle/wrangler.jsonc',
        '--outdir',
        path.join(out, 'dist'),
        '--metafile',
        metafile,
      ],
      { cwd: PACKAGE, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
    );
    const inputs = Object.keys(
      (JSON.parse(readFileSync(metafile, 'utf8')) as { inputs: object }).inputs,
    );
    // The package name resolved to the edge build, and to nothing of the server's.
    // Each input is named from the Worker's folder, three levels under this package's root.
    const built = inputs
      .filter((input) => input.includes('/dist/') && !input.includes('node_modules/'))
      .map((input) => input.replace(/^\.\.\/\.\.\/\.\.\//, ''));
    expect(built).toContain('../agent/dist/edge.js');
    expect(built).toContain('../agent/dist/registry.edge.js');
    // So did this package's: its edge entry with the edge environment, not its Node entry.
    expect(built).toContain('dist/edge.js');
    expect(built).toContain('dist/env-edge.js');
    expect(built).not.toContain('dist/index.js');
    expect(built.filter((input) => /\/(?:server|[^/]*\.server)\.js$/.test(input))).toEqual([]);

    const gzipped = gzipSync(readFileSync(path.join(out, 'dist', 'worker.js'))).byteLength;
    console.log(
      `edge bundle: ${(gzipped / KIB).toFixed(2)} KiB gzipped (${String(gzipped)} bytes), budget ${(BUDGET_BYTES / KIB).toFixed(2)} KiB`,
    );
    expect(gzipped).toBeLessThanOrEqual(BUDGET_BYTES);
    // A bundle far under the measurement is not this Worker's: the budget is then reset, not kept.
    expect(gzipped).toBeGreaterThan(MEASURED_BYTES * 0.5);
  }, 120_000);
});
