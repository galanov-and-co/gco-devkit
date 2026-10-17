// Boundary fixture: a Worker's imports, and a module that imports a built-in no allowlist row names.
import { spawn } from 'node:child_process';

export * from './edge-worker.js';
export const run = spawn;
