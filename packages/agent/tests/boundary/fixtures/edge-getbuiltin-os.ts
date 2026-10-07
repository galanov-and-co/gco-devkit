// Boundary fixture: the edge entry, and a module that asks the process for a built-in.
export * from '../../../src/edge.js';

export const os = (): unknown => process.getBuiltinModule('node:os');
