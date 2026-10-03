// Boundary self-check fixture: the marker check's documented limits (test/boundary.ts). The destructured and
// computed reads below are not seen; only the `typeof` probe is reported, though it is safe.
const { Buffer: Bytes } = globalThis;

export const bytes = Bytes;
export const env = globalThis['process'];
export const hasProcess = typeof process !== 'undefined';
