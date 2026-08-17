import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ExitCode, isMediaLabError } from '../src/errors.js';
import { envFileCandidates, loadFalKey } from '../src/env.js';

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

  /**
   * **REVERSED by contract §12's amendment of 2026-08-16.** Kept rather than
   * deleted, because the old expectation is the thing that must stay wrong.
   *
   * This previously asserted that a missing `$MEDIA_LAB_ENV` path *falls through
   * to the home file* and returned that key. §12 now says the opposite:
   * "`$MEDIA_LAB_ENV` is authoritative when set, and does not fall through at
   * all: if it names a path that does not exist, that is exit 3 with
   * `E_NO_CREDENTIAL`, not a reason to try candidate 2." The old §12 stated the
   * fall-through *and* justified it with "a typo'd `$MEDIA_LAB_ENV` failing
   * loudly beats silently reading a stale key from somewhere else" — the
   * behaviour the rule prevented.
   *
   * **The fixture is what makes this a pin rather than a tautology.** The home
   * file is written with a real, resolvable key, so under the old fall-through
   * this test *succeeds in loading a credential* and fails the assertion. A
   * naive version — no home file, assert `E_NO_CREDENTIAL` — passes under both
   * rules on any machine where candidate 2 happens to be absent, which is most
   * CI machines, and would prove nothing at all.
   */
  it('refuses a missing $MEDIA_LAB_ENV path instead of falling through to the home file', () => {
    const absent = path.join(root, 'nowhere', 'absent.env');
    process.env['MEDIA_LAB_ENV'] = absent;
    // Both fall-through candidates are present and would satisfy the request.
    const home = syntheticKey('home');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect.assertions(6);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.exitCode).toBe(ExitCode.Refused);
      // The message names the override path — the one thing the operator has to
      // fix, and the one a fall-through would never have mentioned.
      expect(error.message).toContain(absent);
      expect(error.message).toContain('$MEDIA_LAB_ENV');
      // And never the key it declined to read.
      expect(error.message).not.toContain(home);
    }
  });

  /**
   * **The positive control**, and it is not optional.
   *
   * Without it the test above cannot distinguish "the fall-through was removed
   * for candidate 1" from "credential loading is broken". Same seeded `homeDir`,
   * same files on disk; the only difference is that `$MEDIA_LAB_ENV` is unset.
   * Candidate 2 must still be found — which is exactly the resolution the test
   * above proves is *not* reached when an override is set and missing.
   */
  it('still resolves the home file when $MEDIA_LAB_ENV is unset — the positive control', () => {
    const home = syntheticKey('home');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(process.env['MEDIA_LAB_ENV']).toBeUndefined();
    expect(loadFalKey({ homeDir, toolDir })).toBe(home);
  });

  /**
   * **The discriminating case for identifying the override by INDEX.**
   *
   * `loadFalKey` decides "this candidate is the override" from its *position* —
   * `envFileCandidates` puts `$MEDIA_LAB_ENV` at `[0]` exactly when one is set —
   * rather than by comparing the path string against the other candidates. That
   * distinction is invisible unless the override happens to name the same path
   * as candidate 2, which is what this sets up: `$MEDIA_LAB_ENV` is
   * `~/.config/media-lab/.env` itself, and that file does not exist.
   *
   * §12's rule is about the *override*, not about the path: an override naming
   * a path that does not exist refuses, whatever that path happens to be. So
   * this must be `E_NO_CREDENTIAL` — and the tool file below carries a
   * resolvable key, so a candidate-identification refactor that decided "this
   * path is just candidate 2" would silently *succeed* here and return it. That
   * is the regression nothing else in this file would catch.
   */
  it('refuses when $MEDIA_LAB_ENV names the home path itself and that file is missing — the override is identified by position, not by path', () => {
    process.env['MEDIA_LAB_ENV'] = homeEnvFile();
    // Deliberately NOT written: the override names a path that does not exist.
    const tool = syntheticKey('tool');
    writeEnvFile(toolEnvFile(), `FAL_KEY=${tool}\n`);

    expect.assertions(5);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.exitCode).toBe(ExitCode.Refused);
      expect(error.message).toContain('$MEDIA_LAB_ENV');
      // Never the key it declined to fall through to.
      expect(error.message).not.toContain(tool);
    }
  });

  /**
   * **An empty `$MEDIA_LAB_ENV` is UNSET**, pinned here.
   *
   * An empty override names no file, so it cannot be authoritative about one:
   * treating it as a set-but-missing path would refuse on every shell that
   * exports the variable empty, and treating it as a candidate would resolve
   * the process's own working directory. It reads as unset, which is also how
   * `$MEDIA_LAB_STUDY` (§1) behaves — one rule for both of the tool's
   * environment overrides.
   *
   * Two halves, and both are needed: the empty value must not *refuse*, and it
   * must not *shadow* the ordinary order either. The home file carries a
   * resolvable key, so anything other than "unset" is visible in the result.
   */
  it('treats an empty $MEDIA_LAB_ENV as unset — it names no file, so the ordinary order applies', () => {
    process.env['MEDIA_LAB_ENV'] = '';
    const home = syntheticKey('home');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(home);
    // And it puts no empty entry on the resolution order the refusal prints.
    expect(envFileCandidates({ homeDir, toolDir })).toEqual([homeEnvFile(), toolEnvFile()]);
  });

  /**
   * The other half of the same pin. With every file absent, an empty override
   * must refuse the way an *unset* one does — "no env file exists on the
   * resolution order" — and must never be reported as an override path that
   * does not exist, which is the message §12 reserves for a real typo.
   */
  it('refuses as an unset override would when $MEDIA_LAB_ENV is empty and no file exists', () => {
    process.env['MEDIA_LAB_ENV'] = '';

    expect.assertions(4);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.exitCode).toBe(ExitCode.Refused);
      expect(error.message).not.toContain('$MEDIA_LAB_ENV is set to');
    }
  });

  /**
   * The override's *existence* is what is authoritative, not its contents: an
   * override that exists and sets no key still refuses, and still does not fall
   * through. That rule is unchanged by the amendment and is asserted here so the
   * two halves cannot drift apart.
   */
  it('refuses an existing $MEDIA_LAB_ENV file that sets no FAL_KEY, without falling through', () => {
    process.env['MEDIA_LAB_ENV'] = overrideEnv;
    writeEnvFile(overrideEnv, 'SOMETHING_ELSE=1\n');
    const home = syntheticKey('home');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);

    expect.assertions(3);
    try {
      loadFalKey({ homeDir, toolDir });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.message).not.toContain(home);
    }
  });

  /**
   * Candidates 2 and 3 keep their fall-through — the amendment narrowed the
   * change to candidate 1, and this is what says so. A missing home file still
   * reaches the tool directory.
   */
  it('still falls through a missing home file to the tool file', () => {
    const tool = syntheticKey('tool');
    writeEnvFile(toolEnvFile(), `FAL_KEY=${tool}\n`);

    expect(loadFalKey({ homeDir, toolDir })).toBe(tool);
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

  /**
   * **§12's refusal, exercised entirely through the `env` seam.**
   *
   * No `process.env` is touched in this test body: the override, the home
   * file's presence and the tool file's key are all supplied as values. Before
   * the seam existed this test could not be written at all — `$MEDIA_LAB_ENV`
   * was a process-global read — and a probe that had to mutate the process
   * instead is how three credential measurements in this phase came back wrong.
   */
  it('refuses a missing $MEDIA_LAB_ENV supplied through options.env, with no process.env mutation', () => {
    const absent = path.join(root, 'nowhere', 'absent.env');
    // Both fall-through candidates would satisfy the request, so a fall-through
    // is visible as a *success* rather than as a different message.
    const home = syntheticKey('home');
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect.assertions(6);
    try {
      loadFalKey({ homeDir, toolDir, env: { MEDIA_LAB_ENV: absent } });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.exitCode).toBe(ExitCode.Refused);
      expect(error.message).toContain(absent);
      expect(error.message).toContain('$MEDIA_LAB_ENV');
      expect(error.message).not.toContain(home);
    }
  });

  it('returns a FAL_KEY supplied through options.env and reads no file', () => {
    const supplied = syntheticKey('supplied');
    // Every file on the order carries a different value, so reading one would show.
    writeEnvFile(homeEnvFile(), `FAL_KEY=${syntheticKey('home')}\n`);
    writeEnvFile(toolEnvFile(), `FAL_KEY=${syntheticKey('tool')}\n`);

    expect(loadFalKey({ homeDir, toolDir, env: { FAL_KEY: supplied } })).toBe(supplied);
  });

  it('resolves the override supplied through options.env when the file exists', () => {
    const override = syntheticKey('override');
    writeEnvFile(overrideEnv, `FAL_KEY=${override}\n`);
    writeEnvFile(homeEnvFile(), `FAL_KEY=${syntheticKey('home')}\n`);

    expect(loadFalKey({ homeDir, toolDir, env: { MEDIA_LAB_ENV: overrideEnv } })).toBe(override);
  });

  /**
   * **The seam suppresses as well as supplies, and that is the harder half.**
   *
   * `process.loadEnvFile` does not overwrite a variable `process.env` already
   * carries, so an injected env without a credential, over a process that has
   * one, would otherwise read the ambient key back out and report that the file
   * supplied it — the same false positive the §12 amendment was written for,
   * one layer down. The ambient value is deliberately set here, and must not
   * reach the result.
   */
  it('does not let an ambient process.env FAL_KEY leak into a suppressed env', () => {
    const ambient = syntheticKey('ambient');
    process.env['FAL_KEY'] = ambient;
    writeEnvFile(homeEnvFile(), 'SOMETHING_ELSE=1\n');

    expect.assertions(4);
    try {
      loadFalKey({ homeDir, toolDir, env: {} });
    } catch (error) {
      expect(isMediaLabError(error)).toBe(true);
      if (!isMediaLabError(error)) return;
      expect(error.code).toBe('E_NO_CREDENTIAL');
      expect(error.message).not.toContain(ambient);
      // And the process is left exactly as it was found.
      expect(process.env['FAL_KEY']).toBe(ambient);
    }
  });

  it('takes the file’s key over an ambient one when the env seam suppresses the ambient', () => {
    const ambient = syntheticKey('ambient');
    const home = syntheticKey('home');
    process.env['FAL_KEY'] = ambient;
    writeEnvFile(homeEnvFile(), `FAL_KEY=${home}\n`);

    expect(loadFalKey({ homeDir, toolDir, env: {} })).toBe(home);
    expect(process.env['FAL_KEY']).toBe(ambient);
  });

  it('defaults to process.env when no env is supplied — existing behaviour is unchanged', () => {
    const exported = syntheticKey('exported');
    process.env['FAL_KEY'] = exported;

    expect(loadFalKey({ homeDir, toolDir })).toBe(exported);
  });

  it('does not call process.exit from the library module', async () => {
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../src/env.ts', import.meta.url), 'utf8'),
    );
    expect(source).not.toContain('process.exit');
  });
});
