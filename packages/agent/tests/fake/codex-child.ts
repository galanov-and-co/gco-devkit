// A child-process double for the Codex transport (phase-4-codex.md step 5): stdio streams, a pid, the spawn call it
// was made by, and a `kill()` that exits it with the signal. Lines the transport writes are read from `written`.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import type { Spawn } from '../../src/harnesses/codex/transport.js';

export interface FakeChild extends ChildProcessWithoutNullStreams {
  /** Every JSON line the transport wrote to stdin, parsed. */
  readonly written: unknown[];
  /** Writes one JSON line to the transport, as the app-server's stdout. */
  reply(message: unknown): void;
  /** Writes raw text to the app-server's stdout. */
  raw(text: string): void;
  /** The process exits: `exit` with the code or signal, then `close`. */
  exitWith(code: number | null, signal: NodeJS.Signals | null): void;
  stdinEnded: boolean;
  signals: NodeJS.Signals[];
}

export function fakeChild(pid = 4242): FakeChild {
  const child = new EventEmitter() as FakeChild;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const written: unknown[] = [];
  let buffer = '';
  stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim() !== '') written.push(JSON.parse(line));
    }
  });
  let exited = false;
  Object.assign(child, {
    pid,
    stdin,
    stdout,
    stderr,
    written,
    stdinEnded: false,
    signals: [],
    reply: (message: unknown) => stdout.write(`${JSON.stringify(message)}\n`),
    raw: (text: string) => stdout.write(text),
    exitWith: (code: number | null, signal: NodeJS.Signals | null) => {
      if (exited) return;
      exited = true;
      child.emit('exit', code, signal);
      stdout.end();
      stderr.end();
      child.emit('close', code, signal);
    },
    kill: (signal: NodeJS.Signals = 'SIGTERM') => {
      child.signals.push(signal);
      queueMicrotask(() => child.exitWith(null, signal));
      return true;
    },
  });
  stdin.on('finish', () => {
    child.stdinEnded = true;
  });
  return child;
}

/** A spawn double that hands out `children` in order and records each call. */
export function fakeSpawn(...children: FakeChild[]): Spawn & {
  calls: { command: string; args: readonly string[]; env: Record<string, string> }[];
} {
  const calls: { command: string; args: readonly string[]; env: Record<string, string> }[] = [];
  const spawn = ((
    command: string,
    args: readonly string[],
    options: { env: Record<string, string> },
  ) => {
    calls.push({ command, args, env: options.env });
    const child = children.shift();
    if (child === undefined) throw new Error('fakeSpawn: no child left');
    return child;
  }) as unknown as Spawn & { calls: typeof calls };
  spawn.calls = calls;
  return spawn;
}
