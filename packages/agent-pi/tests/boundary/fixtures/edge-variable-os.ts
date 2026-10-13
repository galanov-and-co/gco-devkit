// Boundary fixture: a Worker's imports, and a module that loads `node:os` through a specifier built at run time, so no
// literal names it.
export * from './edge-worker.js';

const name = ['node', 'os'].join(':');
export const os = (): Promise<unknown> => import(name);
