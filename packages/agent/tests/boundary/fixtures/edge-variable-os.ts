// Boundary fixture: the edge entry, and a module that loads `node:os` through a specifier built at run time, so no
// literal names it.
export * from '../../../src/edge.js';

const name = ['node', 'os'].join(':');
export const os = (): Promise<unknown> => import(name);
