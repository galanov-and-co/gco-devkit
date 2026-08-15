import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ExitCode, isMediaLabError } from '../src/errors.js';
import { loadFalKey } from '../src/env.js';

/**
 * Every value here is synthetic and generated per test. The real `FAL_KEY` is
 * never read, printed or asserted against — these tests only ever see strings
 * this file made up.
 */
function syntheticKey(label: string): string {
  return `synthetic-${label}-${Math.random().toString(36).slice(2, 10)}`;
}

function writeEnvFile(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body, 'utf8');
}

describe('loadFalKey', () => {
  let root: string;
  let homeDir: string;
  let toolDir: string;
  let overrideEnv: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'media-lab-env-'));
    homeDir = path.join(root, 'home');
    toolDir = path.join(root, 'tool');
    overrideEnv = path.join(root, 'override', 'explicit.env');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(toolDir, { recursive: true });
    delete process.env['FAL_KEY'];
    delete process.env['MEDIA_LAB_ENV'];
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const name of Object.keys(process.env)) {
      if (!(name in savedEnv)) delete process.env[name];
    }
    Object.assign(process.env, savedEnv);
  });

  const homeEnvFile = (): string => path.join(homeDir, '.config', 'media-lab', '.env');
  const toolEnvFile = (): string => path.join(toolDir, '.env');

  it('returns an already-set process.env FAL_KEY and reads no file at all', () => {
    const exported = syntheticKey('exported');
    // Every file on the resolution order carries a different value, so reading
    // any one of them would be visible in the result.
    process.env['FAL_KEY'] = exported;
    process.env['MEDIA_LAB_ENV'] = overrideEnv;
    writeEnvFile(overrideEnv, `FAL_KEY=${syntheticKey('override')}\n`);
    writeEnvFile(homeEnvFile(), `FAL_KEY=${syntheticKey('home')}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(exported);
  });

  it('prefers $MEDIA_LAB_ENV over the home and tool files', () => {
    const override = syntheticKey('override');
    process.env['MEDIA_LAB_ENV'] = overrideEnv;
    writeEnvFile(overrideEnv, `FAL_KEY=${override}\n`);
    writeEnvFile(homeEnvFile(), `FAL_KEY=${syntheticKey('home')}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(override);
  });

  it('falls through a missing $MEDIA_LAB_ENV path to the home file', () => {
    const home = syntheticKey('home');
    process.env['MEDIA_LAB_ENV'] = path.join(root, 'nowhere', 'absent.env');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(home);
  });

  it('prefers the home file over the tool directory file', () => {
    const home = syntheticKey('home');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(home);
  });

  it('falls back to the tool directory file when no earlier path exists', () => {
    const tool = syntheticKey('tool');
    writeEnvFile(toolEnvFile(), `FAL_KEY=${tool}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(tool);
  });

  it('refuses with exit 3 / E_NO_CREDENTIAL when no env file exists anywhere', () => {
    // `process.loadEnvFile` throws on a missing path; the named exit is what the
    // maintainer must see on a first run, never a stack trace.
    expect.assertions(4);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.exitCode).toBe(ExitCode.Refused);
      expect(error.message).toContain(homeEnvFile());
    }
  });

  it('refuses with exit 3 / E_NO_CREDENTIAL when the first file carries no FAL_KEY', () => {
    // First hit wins: the home file exists, so the tool file is never consulted
    // even though it would have satisfied the request.
    writeEnvFile(homeEnvFile(), 'SOMETHING_ELSE=1\n');
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect.assertions(4);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.exitCode).toBe(ExitCode.Refused);
      expect(error.message).toContain(homeEnvFile());
    }
  });

  it('never puts a credential value into the refusal message', () => {
    const tool = syntheticKey('tool');
    writeEnvFile(toolEnvFile(), `FAL_KEY=${tool}\n`);
    // A present but empty assignment is still "absent" — and the refusal must
    // name the path only.
    writeEnvFile(homeEnvFile(), 'FAL_KEY=\n');

    expect.assertions(2);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      expect((error as Error).message).not.toContain(tool);
    }
  });

  it('does not call process.exit from the library module', async () => {
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../src/env.ts', import.meta.url), 'utf8'),
    );
    expect(source).not.toContain('process.exit');
  });
});
