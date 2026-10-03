// Boundary self-check fixture: the marker check's documented limits (test/boundary.ts), one Node global per line
// so each pinned name comes from exactly one place. The destructured `Buffer` and the variable-keyed `require` are
// not seen; the `typeof process` probe is reported, though it is safe.
const { Buffer: Bytes } = globalThis;
const key = 'require';

export const bytes = Bytes;
export const load = globalThis[key];
export const hasProcess = typeof process !== 'undefined';
