/**
 * Pins the build-cache cleanup in `global-setup.ts`: `teardown()` removes the builder `setup()`
 * created, also after a setup that failed half-way or a read-only contract violation, and the exit
 * hook covers a run that ends without `teardown()`.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ─── The wiring in global-setup.ts ───────────────────────────────────────────
//
// `setup()` and `teardown()` run for real; only what would build a scaffold, touch Docker or
// write outside the test's own directory is replaced.

const hoisted = vi.hoisted(() => ({
  start: vi.fn<() => Promise<string | undefined>>(),
  stop: vi.fn<(name: string) => Promise<boolean>>(),
  onExit: vi.fn<(name: string) => () => void>(),
  cancelExit: vi.fn<() => void>(),
  generate: vi.fn<() => Promise<{ projectDir: string; scenarioDir: string }>>(),
  digest: vi.fn<() => Promise<Record<string, string>>>(),
  dir: { value: '' },
}));

vi.mock('./build-cache.js', () => ({
  startAcceptanceBuilder: hoisted.start,
  stopAcceptanceBuilder: hoisted.stop,
  removeBuilderOnExit: hoisted.onExit,
}));
vi.mock('./generate.js', () => ({
  generateViaCreate: hoisted.generate,
  // The binding a real scaffold takes; here it makes the D1 package's migrations folder the setup writes into.
  addBindingTo: vi.fn((scaffold: { projectDir: string }, _worker: string, target: { to: string }) =>
    mkdir(path.join(scaffold.projectDir, 'edge', 'd1', target.to, 'public', 'migrations'), { recursive: true }),
  ),
  runLockfileOnly: vi.fn(() => Promise.resolve()),
}));
vi.mock('./exec.js', () => ({
  runCommand: vi.fn(() => Promise.resolve({ exitCode: 0, output: '' })),
}));
vi.mock('./pseudo-fill.js', () => ({
  pseudoFill: vi.fn(() => Promise.resolve({ calls: 0, written: 0 })),
}));
vi.mock('./ledger.js', () => ({
  startLedgerRun: vi.fn(),
  mergeLedgerParts: vi.fn(() => undefined),
}));
vi.mock('./fixture-path.js', () => ({
  get SHARED_SCAFFOLDS_FIXTURE_PATH() {
    return path.join(hoisted.dir.value, 'fixture.json');
  },
}));
vi.mock('./workspace.js', () => ({
  cleanupAll: vi.fn(() => Promise.resolve()),
  COPY_METHOD_ENV: 'GCO_COPY_METHOD',
  COPY_METHOD_PROBED_ENV: 'GCO_COPY_METHOD_PROBED',
  parseCopyMethod: vi.fn(() => 'copy'),
  resolveCopyMethod: vi.fn(() => Promise.resolve('copy')),
  reapStaleSuiteRootsIfRelocated: vi.fn(() => Promise.resolve([])),
}));
vi.mock('./integrity.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./integrity.js')>()),
  digestProtectedSet: hoisted.digest,
}));

describe('global-setup owns the builder for the run', () => {
  beforeEach(async () => {
    hoisted.dir.value = await mkdtemp(path.join(tmpdir(), 'build-cache-unit-'));
    hoisted.start.mockReset().mockResolvedValue('gco-acceptance-4242');
    hoisted.stop.mockReset().mockResolvedValue(true);
    hoisted.cancelExit.mockReset();
    hoisted.onExit.mockReset().mockReturnValue(hoisted.cancelExit);
    hoisted.generate
      .mockReset()
      .mockResolvedValue({ projectDir: hoisted.dir.value, scenarioDir: hoisted.dir.value });
    hoisted.digest.mockReset().mockResolvedValue({ 'package.json': 'digest' });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    await rm(hoisted.dir.value, { recursive: true, force: true });
  });

  it('teardown() removes the builder setup() created', async () => {
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', undefined);
    const { setup, teardown } = await import('../global-setup.js');
    await setup();
    expect(hoisted.start).toHaveBeenCalledTimes(1);
    expect(hoisted.stop).not.toHaveBeenCalled();
    await teardown();
    expect(hoisted.stop).toHaveBeenCalledWith('gco-acceptance-4242');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('registers the exit hook for the builder and cancels it in teardown()', async () => {
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', undefined);
    const { setup, teardown } = await import('../global-setup.js');
    await setup();
    expect(hoisted.onExit).toHaveBeenCalledWith('gco-acceptance-4242');
    expect(hoisted.cancelExit).not.toHaveBeenCalled();
    await teardown();
    expect(hoisted.cancelExit).toHaveBeenCalledTimes(1);
    // Removal first: a Ctrl-C during `rm` still has the hook as a backstop.
    expect(hoisted.stop.mock.invocationCallOrder[0]).toBeLessThan(
      hoisted.cancelExit.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('keeps the exit hook when teardown() could not remove the builder', async () => {
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', undefined);
    hoisted.stop.mockResolvedValue(false);
    const { setup, teardown } = await import('../global-setup.js');
    await setup();
    await teardown();
    expect(hoisted.stop).toHaveBeenCalledWith('gco-acceptance-4242');
    expect(hoisted.cancelExit).not.toHaveBeenCalled();
  });

  it('teardown() removes the builder after a setup that failed past its creation', async () => {
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', undefined);
    hoisted.generate.mockRejectedValue(new Error('scaffold failed'));
    const { setup, teardown } = await import('../global-setup.js');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(setup()).rejects.toThrow('scaffold failed');
    // No fixture was written, so teardown() fails the run too, and still removes the builder.
    await expect(teardown()).rejects.toThrow('fixture is missing');
    expect(hoisted.stop).toHaveBeenCalledWith('gco-acceptance-4242');
  });

  it('teardown() removes the builder when the read-only contract was broken', async () => {
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { setup, teardown } = await import('../global-setup.js');
    await setup();
    hoisted.digest.mockResolvedValue({ 'package.json': 'changed' });
    await expect(teardown()).rejects.toThrow();
    expect(process.exitCode).toBe(1);
    expect(hoisted.stop).toHaveBeenCalledWith('gco-acceptance-4242');
  });

  it('a run that skips the shared scaffolds still creates and removes its builder', async () => {
    // The private lane runs with GCO_SKIP_SHARED_SCAFFOLDS=1 and builds images (run-postgres-database).
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', '1');
    const { setup, teardown } = await import('../global-setup.js');
    await setup();
    await teardown();
    expect(hoisted.start).toHaveBeenCalledTimes(1);
    expect(hoisted.onExit).toHaveBeenCalledWith('gco-acceptance-4242');
    expect(hoisted.stop).toHaveBeenCalledWith('gco-acceptance-4242');
    expect(hoisted.generate).not.toHaveBeenCalled();
  });
});
