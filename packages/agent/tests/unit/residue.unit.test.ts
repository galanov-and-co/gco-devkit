// The live tier's teardown (tests/live/residue.ts), on a temp TMPDIR: it removes each temp dir a live file made and
// whatever a harness package's live helpers registered, and empties its registry whatever a removal throws. What a
// Claude session and a Codex session leave is each harness package's own (its tests/live/residue.ts).
import type * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { inTempDir, keepResidue, liveTempDir, removeResidue } from '../live/residue.js';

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

describe('the live residue teardown', () => {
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

  it('removes what was registered, each key once, a kind at a time, and counts each kind', () => {
    const removed: string[] = [];
    keepResidue('rollouts', 'a', () => removed.push('rollout a'));
    keepResidue('transcripts', 'a', () => removed.push('transcript a, first'));
    keepResidue('transcripts', 'a', () => removed.push('transcript a'));
    keepResidue('transcripts', 'b', () => removed.push('transcript b'));
    const dir = liveTempDir('agent-residue-kinds');
    expect(inTempDir(dir)).toBe(true);
    expect(inTempDir(join(dir, 'below'))).toBe(true);
    expect(inTempDir(`${dir}-beside`)).toBe(false);
    expect(removeResidue()).toEqual({ transcripts: 2, rollouts: 1, dirs: 1 });
    expect(removed).toEqual(['transcript a', 'transcript b', 'rollout a']);
    expect(existsSync(dir)).toBe(false);
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
  });

  it('a registered removal that throws: the others and the temp dirs are removed, then the first error is thrown', () => {
    const removed: string[] = [];
    const dir = liveTempDir('agent-residue-throwing');
    keepResidue('transcripts', 'bad', () => {
      throw new Error('the first failure');
    });
    keepResidue('rollouts', 'bad', () => {
      throw new Error('the second failure');
    });
    keepResidue('rollouts', 'good', () => removed.push('rollout'));
    expect(() => removeResidue()).toThrow('the first failure');
    expect(removed).toEqual(['rollout']);
    expect(existsSync(dir)).toBe(false);
    expect(removeResidue()).toEqual({ transcripts: 0, rollouts: 0, dirs: 0 });
  });
});
