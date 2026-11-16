/**
 * `setup()` deletes a stale fixture, then refuses a relocated suite base with a `node_modules` in or above it, in every
 * mode.
 * Without `GCO_SKIP_SHARED_SCAFFOLDS=1` it then calls the reap, which acts only on a relocated base, before it builds
 * anything (gco-devkit#536).
 *
 * CI never relocates the base, and this host has no `node_modules` above it, so no acceptance run would notice either
 * call going missing. Each is replaced by a spy that can throw, so `setup()` stops at it. Should a call go missing,
 * `setup()` runs on into a fixture path of its own and a scaffold builder that throws: it fails fast and touches
 * nothing a real run uses.
 */

import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setup } from './global-setup.js';
import { SHARED_SCAFFOLDS_FIXTURE_PATH as FIXTURE_PATH } from './harness/fixture-path.js';
import { refuseNodeModulesAboveBase, suiteBase } from './harness/suite-base.js';
import { COPY_METHOD_ENV, reapStaleSuiteRootsIfRelocated } from './harness/workspace.js';

const STOP = new Error('stop: setup reached the reap');
const REFUSED = new Error('stop: setup reached the node_modules refusal');
const BUILT = new Error('setup went past the reap to build a scaffold');

vi.mock('./harness/generate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harness/generate.js')>()),
  generateViaCreate: vi.fn(() => Promise.reject(BUILT)),
}));

vi.mock('./harness/fixture-path.js', async (importOriginal) => {
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { randomBytes } = await import('node:crypto');
  return {
    ...(await importOriginal<typeof import('./harness/fixture-path.js')>()),
    SHARED_SCAFFOLDS_FIXTURE_PATH: path.join(tmpdir(), `global-setup-unit-${randomBytes(6).toString('hex')}.json`),
  };
});

vi.mock('./harness/suite-base.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harness/suite-base.js')>()),
  refuseNodeModulesAboveBase: vi.fn(),
}));

vi.mock('./harness/workspace.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harness/workspace.js')>()),
  reapStaleSuiteRootsIfRelocated: vi.fn(() => Promise.reject(STOP)),
}));

// The real ones create and remove a Docker builder.
vi.mock('./harness/build-cache.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harness/build-cache.js')>()),
  startAcceptanceBuilder: vi.fn(() => Promise.resolve(undefined)),
}));

// The real one prunes other runs' ledger parts, which is no business of a unit test.
vi.mock('./harness/ledger.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harness/ledger.js')>()),
  startLedgerRun: vi.fn(),
}));

const SAVED = ['GCO_SKIP_SHARED_SCAFFOLDS', COPY_METHOD_ENV] as const;
const saved = Object.fromEntries(SAVED.map((name) => [name, process.env[name]]));

afterEach(async () => {
  vi.clearAllMocks();
  await rm(FIXTURE_PATH, { force: true });
  for (const name of SAVED) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe('global setup', () => {
  it('refuses this host’s suite base before it reaps or builds, when a node_modules is in or above it', async () => {
    delete process.env['GCO_SKIP_SHARED_SCAFFOLDS'];
    process.env[COPY_METHOD_ENV] = 'copy';
    vi.mocked(refuseNodeModulesAboveBase).mockImplementationOnce(() => {
      throw REFUSED;
    });
    await expect(setup()).rejects.toBe(REFUSED);
    expect(vi.mocked(refuseNodeModulesAboveBase).mock.calls).toEqual([[suiteBase()]]);
    expect(vi.mocked(reapStaleSuiteRootsIfRelocated)).not.toHaveBeenCalled();
  });

  it('refuses a relocated base with a node_modules above it when the shared scaffolds are skipped', async () => {
    process.env['GCO_SKIP_SHARED_SCAFFOLDS'] = '1';
    const real = await vi.importActual<typeof import('./harness/suite-base.js')>('./harness/suite-base.js');
    // The real refusal, on this host's base as a relocated one, with a node_modules at the filesystem root.
    vi.mocked(refuseNodeModulesAboveBase).mockImplementationOnce((base) => {
      real.refuseNodeModulesAboveBase({ ...base, relocated: true }, (file) => file === '/node_modules');
    });
    await expect(setup()).rejects.toThrow(/^\/node_modules is in or above the acceptance suite base /);
    expect(vi.mocked(refuseNodeModulesAboveBase).mock.calls).toEqual([[suiteBase()]]);
    expect(vi.mocked(reapStaleSuiteRootsIfRelocated)).not.toHaveBeenCalled();
  });

  it.each([
    ['with the shared scaffolds', undefined],
    ['when the shared scaffolds are skipped', '1'],
  ])('deletes a stale fixture before the node_modules refusal, %s', async (_mode, skip) => {
    if (skip === undefined) delete process.env['GCO_SKIP_SHARED_SCAFFOLDS'];
    else process.env['GCO_SKIP_SHARED_SCAFFOLDS'] = skip;
    process.env[COPY_METHOD_ENV] = 'copy';
    await writeFile(FIXTURE_PATH, '{}');
    let fixtureAtRefusal: boolean | undefined;
    vi.mocked(refuseNodeModulesAboveBase).mockImplementationOnce(() => {
      fixtureAtRefusal = existsSync(FIXTURE_PATH);
      throw REFUSED;
    });
    await expect(setup()).rejects.toBe(REFUSED);
    expect(fixtureAtRefusal).toBe(false);
  });

  it('reaps this host’s suite base before it builds a shared scaffold', async () => {
    delete process.env['GCO_SKIP_SHARED_SCAFFOLDS'];
    // A pin skips the copy-method probe.
    process.env[COPY_METHOD_ENV] = 'copy';
    await expect(setup()).rejects.toBe(STOP);
    expect(vi.mocked(reapStaleSuiteRootsIfRelocated).mock.calls).toEqual([[suiteBase()]]);
  });
});
