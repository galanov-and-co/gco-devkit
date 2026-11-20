/**
 * A `git commit` raced by a background process that keeps rewriting the index,
 * for run-lefthook's secret-scan Leg E.
 */

import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { CommandResult } from './exec.js';
import { gitCommit } from './git.js';

/** A commit attempt that lost `index.lock` to the writer before any hook ran is retried this many times. */
const WRITER_LOCK_RETRIES = 5;

export interface IndexWriterOptions {
  /** A tracked file the writer touches before each `git status`, so every status rewrites the index. */
  readonly touched: string;
  /** Replaces the writer's loop body. Unit tests only. */
  readonly iteration?: string;
  /** The commit's own timeout. */
  readonly timeout?: number;
}

export interface IndexWriterCommit {
  /** The commit attempt that reached the pre-commit hook. */
  readonly result: CommandResult;
  /** Attempts retried because the writer held `index.lock`. */
  readonly lockRetries: number;
}

/** `git commit -m message` with the index writer running. */
export async function commitUnderIndexWriter(
  checkout: string,
  message: string,
  opts: IndexWriterOptions,
): Promise<IndexWriterCommit> {
  let lockRetries = 0;
  for (let attempt = 0; attempt <= WRITER_LOCK_RETRIES; attempt++) {
    const stopWriter = startIndexWriter(checkout, opts);
    let result: CommandResult;
    try {
      result = await gitCommit(checkout, message, opts.timeout);
    } finally {
      await stopWriter();
    }
    const lostLock = result.output.includes("index.lock': File exists") && !/leaks found/i.test(result.output);
    if (!lostLock) return { result, lockRetries };
    lockRetries += 1;
  }
  throw new Error('every attempt lost index.lock to the writer');
}

/** Start a process group that keeps rewriting the index; the returned function stops it. */
function startIndexWriter(checkout: string, opts: IndexWriterOptions): () => Promise<void> {
  const body = opts.iteration ?? `touch '${opts.touched}'; git status >/dev/null 2>&1`;
  const writer = spawn('/bin/sh', ['-c', `while :; do ${body}; done`], {
    cwd: checkout,
    detached: true,
    stdio: 'ignore',
  });
  const exited = new Promise<void>((resolve) => writer.once('exit', () => resolve()));
  return async () => {
    if (writer.pid !== undefined) {
      try {
        process.kill(-writer.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    await exited;
    // A killed `git status` can leave its lock behind; the next step must not inherit it.
    await rm(path.join(checkout, '.git', 'index.lock'), { force: true });
  };
}
