/**
 * Pins the build-cache cleanup in `global-setup.ts` (gco-devkit#1249): `teardown()` removes the
 * builder `setup()` created. Delete that call and the first test goes red.
 */
import { mkdtemp, rm } from 'node:fs/promises';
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
  dir: { value: '' },
}));

vi.mock('./build-cache.js', () => ({
  startAcceptanceBuilder: hoisted.start,
  stopAcceptanceBuilder: hoisted.stop,
}));
vi.mock('./generate.js', () => ({
  generateViaCreate: vi.fn(() =>
    Promise.resolve({ projectDir: hoisted.dir.value, scenarioDir: hoisted.dir.value }),
  ),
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
}));
vi.mock('./integrity.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./integrity.js')>()),
  digestProtectedSet: vi.fn(() => Promise.resolve({ 'package.json': 'digest' })),
}));

describe('global-setup owns the builder for the run', () => {
  beforeEach(async () => {
    hoisted.dir.value = await mkdtemp(path.join(tmpdir(), 'build-cache-unit-'));
    hoisted.start.mockReset().mockResolvedValue('gco-acceptance-4242');
    hoisted.stop.mockReset().mockResolvedValue(true);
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

  it('a structure-only run (GCO_SKIP_SHARED_SCAFFOLDS=1) creates no builder', async () => {
    vi.stubEnv('GCO_SKIP_SHARED_SCAFFOLDS', '1');
    const { setup, teardown } = await import('../global-setup.js');
    await setup();
    await teardown();
    expect(hoisted.start).not.toHaveBeenCalled();
    expect(hoisted.stop).not.toHaveBeenCalled();
  });
});
