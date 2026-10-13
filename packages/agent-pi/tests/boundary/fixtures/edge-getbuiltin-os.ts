// Boundary fixture: a Worker's imports, and a module that asks the process for a built-in.
export * from './edge-worker.js';

export const os = (): unknown => process.getBuiltinModule('node:os');
