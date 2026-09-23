import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigLoadError, ConfigManager } from './config-manager.js';

/**
 * `ConfigManager` resolves `.axe.json` two directories above the script it is
 * given, so a fake `scripts/a11y/` under a temp project root stands in for the
 * real entrypoint.
 */
describe('ConfigManager.loadConfig()', () => {
  let root: string;
  let axePath: string;
  let manager: ConfigManager;

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'axe-config-'));
    await fs.mkdir(join(root, 'scripts', 'a11y'), { recursive: true });
    axePath = join(root, '.axe.json');
    manager = new ConfigManager(pathToFileURL(join(root, 'scripts', 'a11y', 'check.ts')).href);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  const write = (value: unknown): Promise<void> =>
    fs.writeFile(axePath, typeof value === 'string' ? value : JSON.stringify(value), 'utf8');

  it('loads an axe.checks block intact', async () => {
    await write({
      urls: [{ path: '/en/', name: 'Homepage' }],
      axe: {
        tags: ['wcag22aa'],
        checks: {
          'target-size': { options: { minSize: 44 } },
          'target-offset': { enabled: false },
        },
      },
    });

    const config = await manager.loadConfig();

    expect(config.axe?.checks).toEqual({
      'target-size': { options: { minSize: 44 } },
      'target-offset': { enabled: false },
    });
  });

  /**
   * A loose schema would strip `option` and leave `{}` — which axe reads as
   * "no override", so the floor silently stays at 24px. The strict entry turns
   * that typo into a refusal.
   */
  it('rejects a check entry whose key is misspelt, naming the file and the key', async () => {
    await write({
      urls: [{ path: '/en/', name: 'Homepage' }],
      axe: { checks: { 'target-size': { option: { minSize: 44 } } } },
    });

    const error = await manager.loadConfig().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConfigLoadError);
    expect((error as ConfigLoadError).message).toBe(
      `Invalid ${axePath}:\n` +
        '✖ Unrecognized key: "option"\n' +
        '  → at axe.checks["target-size"]',
    );
  });

  it('rejects a schema-invalid config instead of returning null', async () => {
    await write({ urls: 'not-an-array' });

    const error = await manager.loadConfig().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConfigLoadError);
    expect((error as ConfigLoadError).message).toBe(
      `Invalid ${axePath}:\n` + '✖ Invalid input: expected array, received string\n  → at urls',
    );
  });

  it('rejects a JSON syntax error, naming the file and the parse error', async () => {
    await write('{\n  "urls": [],\n}\n');

    const error = await manager.loadConfig().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConfigLoadError);
    expect((error as ConfigLoadError).message).toBe(
      `Could not parse ${axePath}: ` +
        `Expected double-quoted property name in JSON at position 16 (line 3 column 1)`,
    );
  });

  it('rejects a missing .axe.json, naming the path it looked at', async () => {
    const error = await manager.loadConfig().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConfigLoadError);
    expect((error as ConfigLoadError).message).toBe(
      `No .axe.json found at ${axePath} — every scaffolded frontend ships one`,
    );
  });
});
