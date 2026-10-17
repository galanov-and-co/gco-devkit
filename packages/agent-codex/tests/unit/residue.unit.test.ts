// What a Codex session leaves, removed by the live tier's teardown (tests/live/residue.ts over the core's), on a temp
// CODEX_HOME: each registered rollout by its exact path, its siblings left in place.
import type * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { removeResidue } from '../../../agent/tests/live/residue.js';
import { keepRollout } from '../live/residue.js';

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
const SIBLING = '0c0b3c2f-9910-4161-aa01-dda308f223d0';

describe('the live residue teardown', () => {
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
