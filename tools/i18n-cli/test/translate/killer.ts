/** The kill worker's driver: a real SIGKILL during a chosen call (workers/kill.ts). */
import { spawn } from 'node:child_process';
import path from 'node:path';

const PACKAGE = path.join(import.meta.dirname, '..', '..');
const WORKER = path.join(import.meta.dirname, 'workers', 'kill.ts');

/** Runs the kill worker with `args` after its path, SIGKILLs it during call `hangAt`, and resolves with its output once it is gone. */
function kill(hangAt: number, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', WORKER, ...args], { cwd: PACKAGE });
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

/** The worker's arguments: `root`, the call to hang at, and `spend` when given. */
const argsOf = (root: string, hangAt: number, spend?: object): string[] => [root, String(hangAt), ...(spend === undefined ? [] : [JSON.stringify(spend)])];

/** Kills a translate run on `root` (under `spend`, when given) during call `hangAt`. */
export function killDuring(root: string, hangAt: number, spend?: object): Promise<string> {
  return kill(hangAt, argsOf(root, hangAt, spend));
}

// quality-check: plants
/** `killDuring` with the plants check on. */
export function killDuringPlants(root: string, hangAt: number, spend: object): Promise<string> {
  return kill(hangAt, [...argsOf(root, hangAt, spend), 'plants']);
}
