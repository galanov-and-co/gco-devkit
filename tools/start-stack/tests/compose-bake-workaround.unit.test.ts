import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BAKE_FS_ENTITLEMENT_ENV,
  bakeWorkaroundEnv,
  needsBakeFsEntitlementWorkaround,
  readComposeShortVersion,
} from '../src/compose-bake-workaround.js';
import { main } from '../src/index.js';

// gco-devkit#1100: every Compose before docker/compose#14325 (provisionally 5.7.0) refuses the
// file-sourced npmrc secret under Buildx >= 0.37.2 unless BUILDX_BAKE_ENTITLEMENTS_FS=0 is in the
// process environment. These tests pin which versions get it and that start-stack hands it to
// `docker compose up` only then. TEMPORARY: retired with the workaround (gco-devkit#1109).

describe('needsBakeFsEntitlementWorkaround', () => {
  it.each([
    '5.6.0',
    '5.6.1',
    'v5.6.1',
    '5.6.12',
    '5.5.1',
    '5.3.1',
    '2.39.0',
    '2.38.2',
    '2.22.0',
    ' 5.6.1\n',
    '5.6.1-rc.1',
    '2.38.2-desktop.1',
  ])('enables it for %j', (version) => {
    expect(needsBakeFsEntitlementWorkaround(version)).toBe(true);
  });

  it.each(['5.7.0', 'v5.7.0', '5.7.0-rc.1', '5.8.0', '6.0.0', '15.6.1', '2.21.0', 'dev', '5.6', 'v5.6.1 extra', ''])(
    'leaves %j alone',
    (version) => {
      expect(needsBakeFsEntitlementWorkaround(version)).toBe(false);
    },
  );

  it('leaves a failed version command alone', () => {
    expect(needsBakeFsEntitlementWorkaround(null)).toBe(false);
  });
});

describe('bakeWorkaroundEnv', () => {
  it('returns the variable for an affected version', () => {
    expect(bakeWorkaroundEnv('5.6.1', {})).toEqual({ [BAKE_FS_ENTITLEMENT_ENV]: '0' });
  });

  it('returns nothing for an unaffected version or a failed version command', () => {
    expect(bakeWorkaroundEnv('5.7.0', {})).toEqual({});
    expect(bakeWorkaroundEnv(null, {})).toEqual({});
  });

  it('never overrides a value the environment already sets', () => {
    expect(bakeWorkaroundEnv('5.6.1', { [BAKE_FS_ENTITLEMENT_ENV]: '1' })).toEqual({});
    expect(bakeWorkaroundEnv('5.6.1', { [BAKE_FS_ENTITLEMENT_ENV]: '' })).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// A fake `docker` on PATH: answers `compose version --short` from FAKE_COMPOSE_VERSION (or fails
// when FAKE_COMPOSE_FAIL is set) and logs every call with the variable as the child saw it.
// ---------------------------------------------------------------------------

const FAKE_DOCKER = `#!/bin/sh
echo "$* | \${BUILDX_BAKE_ENTITLEMENTS_FS-<unset>}" >> "$FAKE_DOCKER_LOG"
if [ "$*" = "compose version --short" ]; then
  [ -n "$FAKE_COMPOSE_FAIL" ] && exit 1
  echo "$FAKE_COMPOSE_VERSION"
fi
exit 0
`;

const ENV_KEYS = [
  'PATH',
  'FAKE_DOCKER_LOG',
  'FAKE_COMPOSE_VERSION',
  'FAKE_COMPOSE_FAIL',
  'STACK_ROOT',
  'COMPOSE_FILE',
  'COMPOSE_PROJECT_NAME',
  BAKE_FS_ENTITLEMENT_ENV,
] as const;

let tempDir: string;
let logPath: string;
let savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-stack-bake-'));
  const binDir = path.join(tempDir, 'bin');
  const projectDir = path.join(tempDir, 'project');
  fs.mkdirSync(binDir);
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(binDir, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(projectDir, '.gco.spec.json'), '{}\n');
  fs.writeFileSync(path.join(projectDir, 'compose.yaml'), 'services: {}\n');
  logPath = path.join(tempDir, 'docker.log');

  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env['PATH'] = `${binDir}${path.delimiter}${savedEnv.PATH ?? ''}`;
  process.env['FAKE_DOCKER_LOG'] = logPath;
  process.env['STACK_ROOT'] = projectDir;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** The variable as the `docker compose up` child saw it. */
function upCallVariable(): string {
  const upLine = fs
    .readFileSync(logPath, 'utf8')
    .split('\n')
    .find((line) => line.startsWith('compose up '));
  expect(upLine, 'start-stack ran docker compose up').toBeDefined();
  return upLine!.split(' | ')[1]!;
}

describe('readComposeShortVersion', () => {
  it('returns the trimmed short version', () => {
    process.env['FAKE_COMPOSE_VERSION'] = 'v5.6.1';
    expect(readComposeShortVersion()).toBe('v5.6.1');
  });

  it('returns null when the version command fails', () => {
    process.env['FAKE_COMPOSE_FAIL'] = '1';
    expect(readComposeShortVersion()).toBeNull();
  });

  it('returns null when docker is not on PATH', () => {
    process.env['PATH'] = path.join(tempDir, 'no-such-dir');
    expect(readComposeShortVersion()).toBeNull();
  });
});

describe('start-stack hands BUILDX_BAKE_ENTITLEMENTS_FS to docker compose up', () => {
  it.each(['5.6.1', 'v5.6.1', '5.5.1', '5.3.1', '2.38.2', '5.6.1-rc.1'])('sets it to 0 on Compose %s', async (version) => {
    process.env['FAKE_COMPOSE_VERSION'] = version;
    await main(['-d']);
    expect(upCallVariable()).toBe('0');
  });

  it.each(['5.7.0', '5.7.0-rc.1', '6.0.0'])('leaves it unset on Compose %s', async (version) => {
    process.env['FAKE_COMPOSE_VERSION'] = version;
    await main(['-d']);
    expect(upCallVariable()).toBe('<unset>');
  });

  it('keeps a value the developer exported', async () => {
    process.env['FAKE_COMPOSE_VERSION'] = '5.6.1';
    process.env[BAKE_FS_ENTITLEMENT_ENV] = '1';
    await main(['-d']);
    expect(upCallVariable()).toBe('1');
  });

  it('sets it only on the up call, not on the version or ps probes', async () => {
    process.env['FAKE_COMPOSE_VERSION'] = '5.6.1';
    await main(['-d']);
    const others = fs
      .readFileSync(logPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0 && !line.startsWith('compose up '));
    expect(others.length).toBeGreaterThan(0);
    for (const line of others) expect(line.endsWith(' | <unset>'), line).toBe(true);
  });

  it('refuses before any up call when the version command fails', async () => {
    process.env['FAKE_COMPOSE_FAIL'] = '1';
    await expect(main(['-d'])).rejects.toThrow(/Could not parse Docker Compose version/);
    expect(fs.readFileSync(logPath, 'utf8')).not.toContain('compose up ');
  });
});
