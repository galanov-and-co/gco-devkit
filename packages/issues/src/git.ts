// The `git` runner `schema verify --pending` reads the base ref's schema with. Injectable for
// the same reason the `gh` runner is: the suite drives the verb against a double and never
// spawns a process.

import { spawn } from 'node:child_process';

import type { GhResult } from './gh.js';

export type GitRunner = (options: { args: string[]; cwd: string }) => Promise<GhResult>;

/** Run `git` and capture its output. Never throws and never rejects. */
export const runGit: GitRunner = ({ args, cwd }) =>
  new Promise((resolve) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err: NodeJS.ErrnoException) =>
      resolve({ code: 127, stdout, stderr: String(err.message), spawnError: err.code ?? 'ESPAWN' }),
    );
    child.on('close', (code: number | null) => resolve({ code: code ?? 1, stdout, stderr, spawnError: null }));
  });
