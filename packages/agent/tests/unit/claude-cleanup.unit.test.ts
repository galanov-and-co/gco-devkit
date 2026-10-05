// The transcript cleanup (D16, D29): at the run's end, with no `eventLogDir`, the adapter removes
// `<config dir>/projects/<cwd with non-alphanumerics as '-'>/<sessionId>.jsonl` and `<sessionId>/`, the config dir
// being the session's effective `CLAUDE_CONFIG_DIR` or `~/.claude`.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  leftoverDir,
  removeLeftovers,
  transcriptFile,
} from '../../src/harnesses/claude/cleanup.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-claude-cleanup-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SESSION = '628fdb52-b552-4434-b665-2895d9e81ec9';
const OTHER = '0c0b3c2f-9910-4161-aa01-dda308f223d0';
const CWD = '/work/my project.v2';

describe('the Claude transcript-leftover cleanup', () => {
  it('names the session folder under the effective config dir, or ~/.claude', () => {
    expect(
      leftoverDir({ CLAUDE_CONFIG_DIR: '/cfg' }, { cwd: CWD, sessionId: SESSION, home: '/h' }),
    ).toBe(`/cfg/projects/-work-my-project-v2/${SESSION}`);
    expect(leftoverDir({}, { cwd: CWD, sessionId: SESSION, home: '/h' })).toBe(
      `/h/.claude/projects/-work-my-project-v2/${SESSION}`,
    );
  });

  it('names the transcript beside the folder, from the same checked id', () => {
    expect(
      transcriptFile({ CLAUDE_CONFIG_DIR: '/cfg' }, { cwd: CWD, sessionId: SESSION, home: '/h' }),
    ).toBe(`/cfg/projects/-work-my-project-v2/${SESSION}.jsonl`);
    expect(() => transcriptFile({}, { cwd: CWD, sessionId: '../x', home: '/h' })).toThrow(
      /not a session id/,
    );
  });

  it('reads an empty CLAUDE_CONFIG_DIR as unset: ~/.claude', () => {
    expect(
      leftoverDir({ CLAUDE_CONFIG_DIR: '' }, { cwd: CWD, sessionId: SESSION, home: '/h' }),
    ).toBe(`/h/.claude/projects/-work-my-project-v2/${SESSION}`);
  });

  it('removes that session’s transcript and folder only, on a temp CLAUDE_CONFIG_DIR', () => {
    const config = join(scratch, 'config');
    const project = join(config, 'projects', '-work-my-project-v2');
    mkdirSync(join(project, SESSION, 'tool-results'), { recursive: true });
    writeFileSync(join(project, SESSION, 'tool-results', 'big.txt'), 'x');
    writeFileSync(join(project, `${SESSION}.jsonl`), '{}\n');
    mkdirSync(join(project, OTHER), { recursive: true });
    writeFileSync(join(project, `${OTHER}.jsonl`), '{}\n');
    removeLeftovers({ CLAUDE_CONFIG_DIR: config }, { cwd: CWD, sessionId: SESSION });
    expect(existsSync(join(project, SESSION))).toBe(false);
    expect(existsSync(join(project, `${SESSION}.jsonl`))).toBe(false);
    expect(existsSync(join(project, OTHER))).toBe(true);
    expect(existsSync(join(project, `${OTHER}.jsonl`))).toBe(true);
    // Nothing there is no failure.
    expect(() =>
      removeLeftovers({ CLAUDE_CONFIG_DIR: config }, { cwd: CWD, sessionId: SESSION }),
    ).not.toThrow();
  });

  it('refuses a session id that is not a plain id, so no other path is removed', () => {
    const config = join(scratch, 'refuse');
    mkdirSync(join(config, 'projects'), { recursive: true });
    writeFileSync(join(config, 'projects', 'x.jsonl'), '{}\n');
    for (const sessionId of ['', '..', '../x', 'a/b']) {
      expect(() => removeLeftovers({ CLAUDE_CONFIG_DIR: config }, { cwd: CWD, sessionId })).toThrow(
        /not a session id/,
      );
    }
    expect(existsSync(join(config, 'projects'))).toBe(true);
    expect(existsSync(join(config, 'projects', 'x.jsonl'))).toBe(true);
  });
});
