// The live tier's teardown (tests/live/residue.ts), on a temp CLAUDE_CONFIG_DIR and a temp TMPDIR: it removes each
// registered session's transcript, its folder and its `session-env/<sessionId>/`, and a temp cwd's project folder,
// and leaves every other session's files and a non-temp cwd's project folder in place; and each registered Codex
// rollout by its exact path, leaving its siblings.
import type * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { keepRollout, keepTranscript, liveTempDir, removeResidue } from '../live/residue.js';

// `rmSync` passes through, except for a path the test names: it throws there whatever the uid, root included.
const failing = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof nodeFs>();
  const rmSync: typeof fs.rmSync = (path, options) => {
    if (failing.has(String(path))) throw new Error(`forced failure removing ${String(path)}`);
    fs.rmSync(path, options);
  };
  return { ...fs, rmSync, default: { ...fs, rmSync } };
});

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-residue-')));
const savedTmpdir = process.env['TMPDIR'];
beforeAll(() => {
  process.env['TMPDIR'] = join(scratch, 'tmp');
  mkdirSync(join(scratch, 'tmp'));
});
afterAll(() => {
  if (savedTmpdir === undefined) delete process.env['TMPDIR'];
  else process.env['TMPDIR'] = savedTmpdir;
  rmSync(scratch, { recursive: true, force: true });
});

const TEMP_SESSION = '628fdb52-b552-4434-b665-2895d9e81ec9';
const KEPT_SESSION = '1f6a0c1e-5d0b-4f3c-9a7e-0b2c4d6e8f10';
const SIBLING = '0c0b3c2f-9910-4161-aa01-dda308f223d0';
const PACKAGE_CWD = '/work/my package';

/** A session's transcript and folder, as the CLI leaves them, under `<config>/projects/<mangled cwd>/`. */
const transcriptOf = (config: string, cwd: string, sessionId: string) => {
  const project = join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(join(project, sessionId, 'tool-results'), { recursive: true });
  writeFileSync(join(project, `${sessionId}.jsonl`), '{}\n');
  mkdirSync(join(config, 'session-env', sessionId), { recursive: true });
  return project;
};

describe('the live residue teardown', () => {
  it('removes what each registered session left, and a temp cwd’s project folder only', () => {
    const config = join(scratch, 'config');
    const cwd = liveTempDir('agent-residue-cwd');
    expect(cwd.startsWith(join(scratch, 'tmp'))).toBe(true);
    const tempProject = transcriptOf(config, cwd, TEMP_SESSION);
    mkdirSync(join(tempProject, 'memory'));
    const packageProject = transcriptOf(config, PACKAGE_CWD, KEPT_SESSION);
    transcriptOf(config, PACKAGE_CWD, SIBLING);
    keepTranscript({ configDir: config, cwd, sessionId: TEMP_SESSION });
    keepTranscript({ configDir: config, cwd: PACKAGE_CWD, sessionId: KEPT_SESSION });

    expect(removeResidue()).toEqual({ transcripts: 2, rollouts: 0, dirs: 1 });

    // The temp cwd: its whole project folder, and the temp dir itself.
    expect(existsSync(tempProject)).toBe(false);
    expect(existsSync(cwd)).toBe(false);
    // The non-temp cwd: the registered session's `.jsonl` and folder go, the folder and the sibling stay.
    expect(existsSync(join(packageProject, `${KEPT_SESSION}.jsonl`))).toBe(false);
    expect(existsSync(join(packageProject, KEPT_SESSION))).toBe(false);
    expect(existsSync(packageProject)).toBe(true);
    expect(existsSync(join(packageProject, `${SIBLING}.jsonl`))).toBe(true);
    expect(existsSync(join(packageProject, SIBLING))).toBe(true);
    // session-env: each registered id's folder goes, the sibling's stays.
    expect(existsSync(join(config, 'session-env', TEMP_SESSION))).toBe(false);
    expect(existsSync(join(config, 'session-env', KEPT_SESSION))).toBe(false);
    expect(existsSync(join(config, 'session-env', SIBLING))).toBe(true);
    // The registry is emptied: a second teardown removes nothing.
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
  });

  it('refuses a registered id that is not a plain id, and removes no session-env entry', () => {
    const config = join(scratch, 'refuse');
    mkdirSync(join(config, 'session-env', 'x'), { recursive: true });
    keepTranscript({ configDir: config, cwd: PACKAGE_CWD, sessionId: '../session-env/x' });
    expect(() => removeResidue()).toThrow(/not a session id/);
    expect(existsSync(join(config, 'session-env', 'x'))).toBe(true);
  });

  it('a malformed id among valid ones: the valid ones and the temp dirs are removed, then it throws', () => {
    const config = join(scratch, 'mixed');
    const cwd = liveTempDir('agent-residue-mixed');
    const project = transcriptOf(config, PACKAGE_CWD, KEPT_SESSION);
    transcriptOf(config, PACKAGE_CWD, SIBLING);
    keepTranscript({ configDir: config, cwd: PACKAGE_CWD, sessionId: '../escape' });
    keepTranscript({ configDir: config, cwd: PACKAGE_CWD, sessionId: KEPT_SESSION });
    expect(() => removeResidue()).toThrow(/not a session id/);
    expect(existsSync(join(project, `${KEPT_SESSION}.jsonl`))).toBe(false);
    expect(existsSync(join(project, KEPT_SESSION))).toBe(false);
    expect(existsSync(join(config, 'session-env', KEPT_SESSION))).toBe(false);
    expect(existsSync(join(config, 'session-env', SIBLING))).toBe(true);
    expect(existsSync(cwd)).toBe(false);
    // The registry is emptied even so.
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
  });

  it('a temp dir whose removal throws: the other temp dirs are removed, then it throws', () => {
    const locked = liveTempDir('agent-residue-locked');
    const other = liveTempDir('agent-residue-other');
    failing.add(locked);
    try {
      expect(() => removeResidue()).toThrow(`forced failure removing ${locked}`);
      expect(existsSync(locked)).toBe(true);
      expect(existsSync(other)).toBe(false);
      expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
    } finally {
      failing.delete(locked);
    }
  });

  it('removes each registered Codex rollout by its exact path, and leaves its siblings', () => {
    const home = join(scratch, 'codex');
    const day = join(home, 'sessions', '2026', '10', '05');
    mkdirSync(day, { recursive: true });
    const file = join(day, `rollout-2026-10-05T01-02-03-${TEMP_SESSION}.jsonl`);
    const sibling = join(day, `rollout-2026-10-05T01-02-04-${SIBLING}.jsonl`);
    writeFileSync(file, '{}\n');
    writeFileSync(sibling, '{}\n');
    keepRollout({ file, home, threadId: TEMP_SESSION });
    keepRollout({ file, home, threadId: TEMP_SESSION });
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 1, dirs: 0 });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(sibling)).toBe(true);
    expect(existsSync(day)).toBe(true);
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
  });

  it('refuses a rollout outside <CODEX_HOME>/sessions/ or not named for its thread, and removes nothing', () => {
    const home = join(scratch, 'codex-refuse');
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const outside = join(home, `rollout-${TEMP_SESSION}.jsonl`);
    const misnamed = join(home, 'sessions', `rollout-${SIBLING}.jsonl`);
    writeFileSync(outside, '{}\n');
    writeFileSync(misnamed, '{}\n');
    keepRollout({ file: outside, home, threadId: TEMP_SESSION });
    expect(() => removeResidue()).toThrow(/is not this thread's rollout/);
    keepRollout({ file: misnamed, home, threadId: TEMP_SESSION });
    expect(() => removeResidue()).toThrow(/is not this thread's rollout/);
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(misnamed)).toBe(true);
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
  });
});
