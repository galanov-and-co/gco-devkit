/**
 * Which providers are logged in, read from the recorded output of both CLIs, each on the stream it really uses: claude
 * prints JSON on stdout, codex prints its status on stderr with stdout empty (AI-first localization PD-95).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { cliLogins, readLogins } from '../../src/translate/client.js';
import type { StatusOutput } from '../../src/translate/client.js';
import { FIXTURES } from '../helpers.js';

type Name = 'claude-in' | 'claude-out' | 'codex-in' | 'codex-out';
const RECORDED = JSON.parse(readFileSync(path.join(FIXTURES, '..', 'logins', 'recorded.json'), 'utf8')) as Record<Name, StatusOutput>;

/** The status commands answer from the recording selected per test; nothing is spawned. */
let answers: { claude: Name; codex: Name } = { claude: 'claude-in', codex: 'codex-in' };
vi.mock('node:child_process', () => ({
  execFile: (command: string, _args: string[], _options: unknown, done: (error: unknown, stdout: string, stderr: string) => void) => {
    const out = RECORDED[command === 'claude' ? answers.claude : answers.codex];
    done(out.code === 0 ? null : Object.assign(new Error('exit'), { code: out.code }), out.stdout, out.stderr);
  },
}));

describe('cliLogins', () => {
  it.each([
    ['claude-in', 'codex-in', ['claude', 'codex']],
    ['claude-in', 'codex-out', ['claude']],
    ['claude-out', 'codex-in', ['codex']],
    ['claude-out', 'codex-out', []],
  ] as const)('reads %s and %s as %j', async (claude, codex, expected) => {
    answers = { claude, codex };
    expect(await cliLogins()).toEqual(expected);
  });

  it('records codex on stderr only, so a stdout-only reader cannot see it', () => {
    expect(RECORDED['codex-in'].stdout).toBe('');
    expect(RECORDED['codex-in'].stderr).toBe('Logged in using ChatGPT\n');
  });
});

describe('readLogins', () => {
  it('does not take "Not logged in" for a login, even with exit 0', () => {
    expect(readLogins(RECORDED['claude-out'], { code: 0, stdout: '', stderr: 'Not logged in\n' })).toEqual([]);
  });

  it('does not take "Logged in using" for a login with a non-zero exit, on either stream', () => {
    expect(readLogins(RECORDED['claude-out'], { ...RECORDED['codex-in'], code: 1 })).toEqual([]);
    expect(readLogins(RECORDED['claude-out'], { code: 1, stdout: 'Logged in using ChatGPT\n', stderr: '' })).toEqual([]);
  });

  it('reads codex on stdout too', () => {
    expect(readLogins(RECORDED['claude-out'], { code: 0, stdout: 'Logged in using ChatGPT\n', stderr: '' })).toEqual(['codex']);
  });

  it('reads claude on stdout only, where it prints logged in or not', () => {
    expect(readLogins({ code: 0, stdout: '', stderr: RECORDED['claude-in'].stdout }, RECORDED['codex-out'])).toEqual([]);
  });

  it('does not take loggedIn true with a non-zero exit', () => {
    expect(readLogins({ ...RECORDED['claude-in'], code: 1 }, RECORDED['codex-out'])).toEqual([]);
  });
});
