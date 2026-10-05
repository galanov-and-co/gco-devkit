import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  processSections,
  recordCall,
  recordProcess,
  saveCapture,
  writeProbe,
  writeRecording,
  type Recorded,
} from './record.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-record-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const fresh = (): string => join(scratch, `r${(n += 1)}`);

async function* frames(values: unknown[], error?: unknown): AsyncIterable<unknown> {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
  // A vendor SDK may throw anything; thrownEnd must read what it is given.
  // eslint-disable-next-line @typescript-eslint/only-throw-error
  if (error !== undefined) throw error;
}

describe('recordCall: a vendor call’s frames and how it ended (D3)', () => {
  it('two frames then a throw: both frames, then { end: throw, message }', async () => {
    expect(await recordCall(() => frames([{ a: 1 }, { b: 2 }], new Error('vendor broke')))).toEqual(
      {
        frames: [{ a: 1 }, { b: 2 }],
        end: { end: 'throw', message: 'vendor broke' },
      },
    );
  });

  it('a refused fetch: the code from cause.code', async () => {
    const refused = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
    });
    expect(await recordCall(() => frames([], refused))).toEqual({
      frames: [],
      end: { end: 'throw', message: 'fetch failed', code: 'ECONNREFUSED' },
    });
  });

  it('a throw before any frame: only the end; error.code wins over cause.code', async () => {
    const thrown = Object.assign(new Error('nope', { cause: { code: 'B' } }), { code: 'A' });
    expect(await recordCall(() => frames([], thrown))).toEqual({
      frames: [],
      end: { end: 'throw', message: 'nope', code: 'A' },
    });
    expect(
      await recordCall(() => {
        throw new Error('sync');
      }),
    ).toEqual({ frames: [], end: { end: 'throw', message: 'sync' } });
    expect(await recordCall(() => frames([], 'a string'))).toEqual({
      frames: [],
      end: { end: 'throw', message: 'a string' },
    });
  });

  it('a call that ends normally has no end', async () => {
    expect(await recordCall(() => frames([1]))).toEqual({ frames: [1] });
  });
});

describe('recordProcess', () => {
  it('a vendor process that exits: its JSON-line frames, then { end: exit, signal }', async () => {
    const script =
      "process.stdout.write(JSON.stringify({ a: 1 }) + '\\n' + JSON.stringify({ b: 2 }) + '\\n', () => process.kill(process.pid, 'SIGTERM'))";
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    expect(await recordProcess(child)).toEqual({
      frames: [{ a: 1 }, { b: 2 }],
      end: { end: 'exit', signal: 'SIGTERM' },
    });
  });

  it('keeps a line that is not JSON as text, and records a plain exit with no signal', async () => {
    const child = spawn(process.execPath, ['-e', "console.log('not json'); process.exit(3)"], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(await recordProcess(child)).toEqual({
      frames: ['not json'],
      end: { end: 'exit', signal: null },
    });
  });
});

describe('writeRecording', () => {
  const recorded: Recorded = { frames: [{ text: 'hello' }], end: { end: 'throw', message: 'x' } };
  const base = {
    adapter: 'fake',
    caseName: 'input-text',
    vendor: 'fake-cli',
    version: '1.0.0',
    liveKeys: [],
    // No machine names, so a case's frames are not refused on a machine whose host or user they name (`claude`).
    machine: {},
  };

  it('writes recordings/<adapter>/<case>.json with its header, the frames and the end', () => {
    const dir = fresh();
    const result = writeRecording({
      ...base,
      dir,
      recorded,
      now: () => new Date('2026-10-03T00:00:00.000Z'),
    });
    const file = join(dir, 'fake', 'input-text.json');
    expect(result).toEqual({ written: true, file });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      vendor: 'fake-cli',
      version: '1.0.0',
      recordedAt: '2026-10-03T00:00:00.000Z',
      source: 'live',
      case: 'input-text',
      frames: [{ text: 'hello' }],
      end: { end: 'throw', message: 'x' },
    });
  });

  it('a retried case keeps each query’s frames and ending under its q index, in order (D3, D29 S5)', () => {
    const dir = fresh();
    const retried = [
      { q: 0, start: { model: 'haiku' } },
      { q: 0, out: { type: 'system', subtype: 'init' } },
      { q: 0, end: 'throw', message: 'Claude Code process terminated by signal SIGKILL' },
      { q: 1, start: { model: 'haiku', resume: 'session-1' } },
      { q: 1, out: { type: 'result', subtype: 'success' } },
      { q: 1, end: 'done' },
    ];
    writeRecording({ ...base, caseName: 'retry-transient', dir, recorded: { frames: retried } });
    const written = JSON.parse(readFileSync(join(dir, 'fake', 'retry-transient.json'), 'utf8')) as {
      frames: { q: number }[];
      end?: unknown;
    };
    expect(written.frames).toEqual(retried);
    expect(written.end).toBeUndefined();
  });

  it('scrubs before writing', () => {
    const dir = fresh();
    writeRecording({ ...base, dir, recorded: { frames: [{ cwd: '/Users/someone/x' }] } });
    expect(readFileSync(join(dir, 'fake', 'input-text.json'), 'utf8')).toContain('<home>/x');
  });

  it('refuses a capture holding the recording machine’s host or user as a word, naming the class, never the value', () => {
    const cases = [
      {
        machine: { host: 'echo' },
        frame: { text: 'the echo server' },
        names: 'host name is a word',
      },
      { machine: { user: 'vscode' }, frame: { source: 'vscode' }, names: 'user name is a word' },
      {
        machine: { host: 'echo', user: 'vscode' },
        frame: { vscode: 'the echo server' },
        names: 'host and user names are words',
      },
    ];
    for (const { machine, frame, names } of cases) {
      const dir = fresh();
      const result = writeRecording({ ...base, dir, machine, recorded: { frames: [frame] } });
      expect(result).toEqual({
        written: false,
        reason: `this machine’s ${names} in the capture: re-record on a machine whose names match nothing recorded`,
      });
      expect(JSON.stringify(result)).not.toMatch(/echo|vscode/);
      expect(existsSync(join(dir, 'fake', 'input-text.json'))).toBe(false);
    }
    expect(
      saveCapture({
        adapter: 'fake',
        caseName: 'x',
        frame: { source: 'vscode' },
        dir: fresh(),
        machine: { user: 'vscode' },
      }),
    ).toEqual({
      written: false,
      reason:
        'this machine’s user name is a word in the capture: re-record on a machine whose names match nothing recorded',
    });
  });

  it('judges the scrubbed capture: a user only inside a home path is written, as a bare word refused', () => {
    const machine = { user: 'quietuser' };
    const home = { recorded: { frames: [{ cwd: '/Users/quietuser/project' }] }, machine };
    const dir = fresh();
    expect(writeRecording({ ...base, ...home, dir })).toMatchObject({ written: true });
    expect(JSON.parse(readFileSync(join(dir, 'fake', 'input-text.json'), 'utf8'))).toMatchObject({
      frames: [{ cwd: '<home>/project' }],
    });
    const bare = { recorded: { frames: [{ by: 'quietuser' }] }, machine };
    expect(writeRecording({ ...base, ...bare, dir: fresh() })).toMatchObject({ written: false });
  });

  it('writes the same frames unchanged on a neutral machine, and an identifier holding the name on any', () => {
    const frames = [
      { text: 'the echo server' },
      { source: 'vscode' },
      { tool: 'mcp__echo__ping, echo.js' },
    ];
    for (const machine of [{}, { host: 'Build-Box-7.local', user: 'quietuser' }]) {
      const dir = fresh();
      expect(writeRecording({ ...base, dir, machine, recorded: { frames } }).written).toBe(true);
      const written = JSON.parse(readFileSync(join(dir, 'fake', 'input-text.json'), 'utf8')) as {
        frames: unknown[];
      };
      expect(written.frames).toEqual(frames);
    }
    const dir = fresh();
    expect(
      writeRecording({
        ...base,
        dir,
        machine: { host: 'echo' },
        recorded: { frames: [frames[2]] },
      }),
    ).toMatchObject({ written: true });
  });

  it('rewrites the recording session as <session>, at capture only', () => {
    const dir = fresh();
    writeRecording({
      ...base,
      dir,
      machine: { session: 'abcdef12-3456-4789-8abc-def012345678' },
      recorded: { frames: [{ text: 'for abcdef12' }] },
    });
    expect(readFileSync(join(dir, 'fake', 'input-text.json'), 'utf8')).toContain('for <session>');
  });

  it('writes no file when residue survives the scrub', () => {
    const dir = fresh();
    // A secret split across a key and its value survives the value patterns: the residue check catches the key.
    const result = writeRecording({
      ...base,
      dir,
      recorded: { frames: [{}] },
      scrubber: (v) => ({ v, leak: 'sk-ant-api03-LEAKED00000000' }),
    });
    expect(result).toEqual({ written: false, reason: 'residue: key at $.leak' });
    expect(existsSync(join(dir, 'fake', 'input-text.json'))).toBe(false);
  });

  it('writes no file when the output holds the live key string', () => {
    const dir = fresh();
    const liveKey = 'plain-live-key-without-a-known-prefix';
    const result = writeRecording({
      ...base,
      dir,
      liveKeys: [liveKey],
      recorded: { frames: [{ echo: `got ${liveKey}` }] },
    });
    expect(result).toEqual({ written: false, reason: 'the live key string is in the recording' });
    expect(existsSync(join(dir, 'fake'))).toBe(false);
  });
});

describe('writeProbe', () => {
  const probe = {
    vendor: 'fake-cli',
    version: '1.0.0',
    source: 'probe',
    variant: 'login',
    frames: [],
  };

  it('writes recordings/<adapter>/<name>.json, scrubbed, its fields as given', () => {
    const dir = fresh();
    const frames = [{ by: 'a@b.example' }];
    expect(
      writeProbe({
        adapter: 'fake',
        name: 'guard-login',
        probe: { ...probe, frames },
        dir,
        machine: {},
      }),
    ).toEqual({ written: true, file: join(dir, 'fake', 'guard-login.json') });
    expect(JSON.parse(readFileSync(join(dir, 'fake', 'guard-login.json'), 'utf8'))).toEqual({
      ...probe,
      frames: [{ by: '<email>' }],
    });
  });

  it('refuses a probe holding the machine’s user as a word, or residue, writing nothing', () => {
    const dir = fresh();
    const named = { ...probe, frames: [{ source: 'vscode' }] };
    expect(
      writeProbe({ adapter: 'fake', name: 'g', probe: named, dir, machine: { user: 'vscode' } }),
    ).toEqual({
      written: false,
      reason:
        'this machine’s user name is a word in the capture: re-record on a machine whose names match nothing recorded',
    });
    const residue = {
      ...probe,
      frames: [{ token: 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789' }],
    };
    const unscrubbed = writeProbe({
      adapter: 'fake',
      name: 'g',
      probe: residue,
      dir,
      machine: {},
      scrubber: (v) => v,
    });
    expect(unscrubbed.written ? 'written' : unscrubbed.reason).toMatch(/^residue: /);
    expect(existsSync(join(dir, 'fake'))).toBe(false);
  });
});

describe('saveCapture', () => {
  it('saves the scrubbed vendor frame to captured/<adapter>/<case>.json, or nothing when residue or a machine name survives', () => {
    const dir = fresh();
    expect(
      saveCapture({ dir, adapter: 'fake', caseName: 'error-limit', frame: { by: 'a@b.example' } }),
    ).toEqual({
      written: true,
      file: join(dir, 'fake', 'error-limit.json'),
    });
    expect(JSON.parse(readFileSync(join(dir, 'fake', 'error-limit.json'), 'utf8'))).toEqual({
      by: '<email>',
    });
    expect(
      saveCapture({ dir, adapter: 'fake', caseName: 'x', frame: {}, liveKeys: ['{}'] }),
    ).toMatchObject({ written: false });
    const machine = { host: 'Build-Box-7' };
    expect(
      saveCapture({
        dir,
        adapter: 'fake',
        caseName: 'host',
        frame: { on: 'Build-Box-7' },
        machine,
      }),
    ).toMatchObject({ written: false });
    expect(existsSync(join(dir, 'fake', 'host.json'))).toBe(false);
  });
});

describe('processSections', () => {
  it('codex recording splits per app-server spawn', () => {
    const dir = fresh();
    const recorded = processSections([
      {
        frames: [{ sent: { id: 1, method: 'initialize' } }],
        end: { end: 'exit', signal: 'SIGKILL' },
      },
      { frames: [{ received: { id: 1, result: {} } }], end: { end: 'exit', signal: null } },
    ]);
    const result = writeRecording({
      adapter: 'codex',
      caseName: 'retry-transient',
      vendor: '@openai/codex',
      version: '0.0.0',
      recorded,
      liveKeys: [],
      dir,
    });
    expect(result).toMatchObject({ written: true });
    const written = JSON.parse(
      readFileSync(join(dir, 'codex', 'retry-transient.json'), 'utf8'),
    ) as { frames: unknown[]; end?: unknown };
    expect(written.frames).toEqual([
      {
        process: 0,
        frames: [{ sent: { id: 1, method: 'initialize' } }],
        end: { end: 'exit', signal: 'SIGKILL' },
      },
      {
        process: 1,
        frames: [{ received: { id: 1, result: {} } }],
        end: { end: 'exit', signal: null },
      },
    ]);
    expect(written).not.toHaveProperty('end');
  });

  it('a spawn still running when the case ended has no ending', () => {
    expect(processSections([{ frames: [] }]).frames).toEqual([{ process: 0, frames: [] }]);
  });
});
