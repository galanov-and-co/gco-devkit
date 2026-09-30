/** The kill worker's driver: a real SIGKILL during a chosen call (workers/kill.ts). */
import { spawn } from 'node:child_process';
import path from 'node:path';

const PACKAGE = path.join(import.meta.dirname, '..', '..');
const WORKER = path.join(import.meta.dirname, 'workers', 'kill.ts');

/**
 * Runs the kill worker on `root` (under `spend`, when given; with the plants check on when `plants`), SIGKILLs it during
 * call `hangAt`, and resolves with its output once it is gone.
 */
export function killDuring(root: string, hangAt: number, spend?: object, plants = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [WORKER, root, String(hangAt), ...(spend === undefined ? [] : [JSON.stringify(spend)]), ...(plants ? ['plants'] : [])];
    const child = spawn(process.execPath, ['--import', 'tsx', ...args], { cwd: PACKAGE });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += String(chunk);
      if (out.includes(`hanging ${hangAt}`)) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk: Buffer) => void (err += String(chunk)));
    child.on('exit', (code, signal) => (signal === 'SIGKILL' ? resolve(out) : reject(new Error(`worker exited ${code}: ${out}${err}`))));
  });
}
