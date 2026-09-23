import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ConfigManagerModule from './config-manager.js';

const mockLoadConfig = vi.fn<() => Promise<unknown>>();
const mockCreateReportDirectory = vi.fn<() => Promise<string>>();
const mockCheckExistingServer = vi.fn<() => Promise<unknown>>();
const mockStartPreviewServer = vi.fn<() => Promise<unknown>>();
const mockCleanup = vi.fn<() => Promise<void>>();
const mockVerifyBrowserAvailable = vi.fn<() => Promise<void>>();

// `ConfigLoadError` stays real: `main` tells a load failure from any other
// error by `instanceof`, so a stand-in class would test nothing.
vi.mock('./config-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigManagerModule>();
  class ConfigManager {
    loadConfig = mockLoadConfig;
    createReportDirectory = mockCreateReportDirectory;
  }
  return { ...actual, ConfigManager };
});

vi.mock('./server-manager.js', () => {
  class ServerManager {
    checkExistingServer = mockCheckExistingServer;
    startPreviewServer = mockStartPreviewServer;
    cleanup = mockCleanup;
  }
  return { ServerManager };
});

vi.mock('./accessibility-tester.js', () => {
  class AccessibilityTester {
    verifyBrowserAvailable = mockVerifyBrowserAvailable;
  }
  return { AccessibilityTester };
});

describe('check-accessibility main', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockCleanup.mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // One case per `ConfigLoadError` the loader throws; the messages themselves
  // are pinned in config-manager.unit.test.ts.
  it.each([
    [
      'schema-invalid',
      'Invalid /p/.axe.json:\n✖ Unrecognized key: "option"\n  → at axe.checks["target-size"]',
    ],
    ['unparseable', 'Could not parse /p/.axe.json: Unexpected token'],
    ['missing', 'No .axe.json found at /p/.axe.json — every scaffolded frontend ships one'],
  ])(
    'a %s .axe.json exits 1 with only its error, before any browser or server starts',
    async (_shape, message) => {
      const { ConfigLoadError } = await import('./config-manager.js');
      mockLoadConfig.mockRejectedValue(new ConfigLoadError(message));
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const { main } = await import('./check-accessibility.js');
      const exitCode = await main();

      expect(exitCode).toBe(1);
      expect(errors.mock.calls).toEqual([[`❌ ${message}`]]);
      expect(mockCreateReportDirectory).toHaveBeenCalledTimes(0);
      expect(mockVerifyBrowserAvailable).toHaveBeenCalledTimes(0);
      expect(mockCheckExistingServer).toHaveBeenCalledTimes(0);
      expect(mockStartPreviewServer).toHaveBeenCalledTimes(0);
      expect(mockCleanup).toHaveBeenCalledTimes(1);
    },
  );

  it('an error that is not a load failure still exits 1 through the general handler', async () => {
    const failure = new Error('disk full');
    mockLoadConfig.mockRejectedValue(failure);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { main } = await import('./check-accessibility.js');
    const exitCode = await main();

    expect(exitCode).toBe(1);
    expect(errors.mock.calls).toEqual([
      ['Accessibility check failed', {}, failure],
      ['❌ Accessibility check failed:', failure],
    ]);
    expect(mockCleanup).toHaveBeenCalledTimes(1);
  });
});
