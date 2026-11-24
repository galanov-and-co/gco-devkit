import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isDirectExecution, missingBrowserError } from '../src/index.js';

const PACKAGE_DIR = path.resolve(import.meta.dirname, '..');
const BUILT_ENTRY = path.join(PACKAGE_DIR, 'dist', 'index.js');

// The shape of pnpm's POSIX bin shim (cmd-shim): `node_modules/.bin/<bin>` execs node on the entry through the
// `node_modules/<package>` symlink, so the entry's argv[1] is the symlinked path, never the store's real path.
const SHIM = `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")
exec node "$basedir/../@galanov-and-co/capture-animation/dist/index.js" "$@"
`;

let consumer: string;
let shim: string;

function runShim(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(shim, args, {
    cwd: consumer,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 60_000,
  });
}

beforeAll(() => {
  if (!fs.existsSync(BUILT_ENTRY)) {
    throw new Error(
      `${BUILT_ENTRY} is missing: run \`pnpm build\` in tools/capture-animation first`,
    );
  }
  consumer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'capture-animation-shim-')));
  const scope = path.join(consumer, 'node_modules', '@galanov-and-co');
  fs.mkdirSync(scope, { recursive: true });
  fs.symlinkSync(PACKAGE_DIR, path.join(scope, 'capture-animation'), 'dir');
  const bin = path.join(consumer, 'node_modules', '.bin');
  fs.mkdirSync(bin);
  shim = path.join(bin, 'capture-animation');
  fs.writeFileSync(shim, SHIM, { mode: 0o755 });
});

afterAll(() => {
  if (consumer?.startsWith(fs.realpathSync(os.tmpdir()))) {
    fs.rmSync(consumer, { recursive: true, force: true });
  }
});

describe('the CLI run through a pnpm bin shim', () => {
  it('prints the usage and exits 0 on --help', () => {
    const result = runShim(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('pnpm capture:animation --url <url>');
  });

  it('fails non-zero with the usage when --url is missing', () => {
    const result = runShim([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--url is required');
    expect(result.stderr).toContain('Usage:');
  });

  it('fails non-zero naming the install command when its Chromium build is missing', () => {
    const noBrowsers = fs.mkdtempSync(path.join(consumer, 'no-browsers-'));
    const result = runShim(
      ['--url', 'about:blank', '--duration', '100', '--output', path.join(consumer, 'out')],
      {
        PLAYWRIGHT_BROWSERS_PATH: noBrowsers,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/playwright-core \S+ has no Chromium build installed/);
    expect(result.stderr).toMatch(/node \S+playwright-core[/\\]cli\.js install chromium/);
  });
});

describe('isDirectExecution', () => {
  it('is true for the entry itself and for a symlink to it, false otherwise', () => {
    const source = path.join(PACKAGE_DIR, 'src', 'index.ts');
    const link = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'capture-animation-link-')),
      'index.ts',
    );
    fs.symlinkSync(source, link);
    try {
      expect(isDirectExecution(source)).toBe(true);
      expect(isDirectExecution(link)).toBe(true);
      expect(isDirectExecution(path.join(PACKAGE_DIR, 'package.json'))).toBe(false);
      expect(isDirectExecution(path.join(os.tmpdir(), 'capture-animation-no-such-file.js'))).toBe(
        false,
      );
      expect(isDirectExecution(undefined)).toBe(false);
    } finally {
      fs.rmSync(path.dirname(link), { recursive: true, force: true });
    }
  });
});

describe('missingBrowserError', () => {
  const core = { version: '1.66.0', dir: '/store/playwright-core' };

  it('names the resolved version and its install command for a missing executable', () => {
    const error = missingBrowserError(
      new Error("browserType.launch: Executable doesn't exist at /x"),
      core,
    );
    expect(error?.message).toContain('playwright-core 1.66.0 has no Chromium build installed');
    expect(error?.message).toContain(`node ${path.join(core.dir, 'cli.js')} install chromium`);
  });

  it('leaves any other launch error alone', () => {
    expect(missingBrowserError(new Error('Target closed'), core)).toBeUndefined();
  });
});
