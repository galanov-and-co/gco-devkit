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

  /**
   * One level up from the check entry, the same strip turns a typo into a
   * silent no-op: `check` for `checks` drops the 44px floor back to axe's
   * 24px, `rule` for `rules` drops the owner's disable, and `Axe` for `axe`
   * drops tags and checks together. Every object in the file is strict.
   */
  it.each([
    [
      'axe.check',
      { urls: [{ path: '/en/', name: 'Homepage' }], axe: { check: {} } },
      '✖ Unrecognized key: "check"\n  → at axe',
    ],
    [
      'axe.rule',
      { urls: [{ path: '/en/', name: 'Homepage' }], axe: { rule: {} } },
      '✖ Unrecognized key: "rule"\n  → at axe',
    ],
    [
      'top-level Axe',
      { urls: [{ path: '/en/', name: 'Homepage' }], Axe: {} },
      '✖ Unrecognized key: "Axe"',
    ],
    [
      'reporting.outputdir',
      { urls: [{ path: '/en/', name: 'Homepage' }], reporting: { outputdir: '.a11y' } },
      '✖ Unrecognized key: "outputdir"\n  → at reporting',
    ],
    [
      'urls[0].fiel',
      { urls: [{ path: '/en/', name: 'Homepage', fiel: 'index.html' }] },
      '✖ Unrecognized key: "fiel"\n  → at urls[0]',
    ],
  ])('rejects the misspelt key %s instead of stripping it', async (_key, config, issue) => {
    await write(config);

    const error = await manager.loadConfig().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ConfigLoadError);
    expect((error as ConfigLoadError).message).toBe(`Invalid ${axePath}:\n${issue}`);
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

/**
 * The checked URLs are built on the origin the server answers — 127.0.0.1 for
 * one the check started, the recorded URL for one it adopted — never on a
 * hard-coded `localhost` (galanov-and-co/gco-devkit#1020).
 */
describe('ConfigManager.getTestUrls()', () => {
  let root: string;
  let manager: ConfigManager;

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'axe-urls-'));
    await fs.mkdir(join(root, 'scripts', 'a11y'), { recursive: true });
    manager = new ConfigManager(pathToFileURL(join(root, 'scripts', 'a11y', 'check.ts')).href);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('builds each configured page on the origin it is given', async () => {
    await fs.writeFile(
      join(root, '.axe.json'),
      JSON.stringify({
        urls: [
          { path: '/en/', name: 'Home' },
          { path: '/en/about/', name: 'About' },
        ],
      }),
      'utf8',
    );
    await manager.loadConfig();

    expect(manager.getTestUrls('http://127.0.0.1:4322')).toEqual([
      'http://127.0.0.1:4322/en/',
      'http://127.0.0.1:4322/en/about/',
    ]);
    expect(manager.getTestUrls('http://localhost:4321/')).toEqual([
      'http://localhost:4321/en/',
      'http://localhost:4321/en/about/',
    ]);
  });

  it('falls back to the homepage on that origin when no URL is configured', () => {
    expect(manager.getTestUrls('http://127.0.0.1:4321')).toEqual(['http://127.0.0.1:4321']);
  });
});
