/**
 * `setup()` refuses a suite base with a `node_modules` in or above it, then reaps the base, before it builds anything
 * (gco-devkit#536).
 *
 * Out of `os.tmpdir()` nothing but this call deletes what a crashed run left, and CI never relocates the base, so no
 * acceptance run there would notice the call going missing; nor would one notice the refusal going missing on a host
 * with no `node_modules` above the base. Each is replaced by a spy that can throw, so `setup()` stops at it. Should the call go missing, `setup()` runs on into a fixture path of its own and a scaffold builder that
 * throws: it fails fast and touches nothing a real run uses.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setup } from './global-setup.js';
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

// The real one prunes other runs' ledger parts, which is no business of a unit test.
vi.mock('./harness/ledger.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./harness/ledger.js')>()),
  startLedgerRun: vi.fn(),
}));

const SAVED = ['GCO_SKIP_SHARED_SCAFFOLDS', COPY_METHOD_ENV] as const;
const saved = Object.fromEntries(SAVED.map((name) => [name, process.env[name]]));

afterEach(() => {
  vi.clearAllMocks();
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

  it('reaps this host’s suite base before it builds a shared scaffold', async () => {
    delete process.env['GCO_SKIP_SHARED_SCAFFOLDS'];
    // A pin skips the copy-method probe.
    process.env[COPY_METHOD_ENV] = 'copy';
    await expect(setup()).rejects.toBe(STOP);
    expect(vi.mocked(reapStaleSuiteRootsIfRelocated).mock.calls).toEqual([[suiteBase()]]);
  });
});
