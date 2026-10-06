// Boundary fixture: the edge entry, and a module that imports a built-in no allowlist row names.
import { spawn } from 'node:child_process';

export * from '../../../src/edge.js';
export const run = spawn;
