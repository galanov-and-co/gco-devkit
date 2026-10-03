// Boundary self-check fixture: each name below is bound locally, so none is Node's global and none is reported.
const Buffer = { from: (value) => value };
const process = { env: {} };

export const bytes = Buffer.from('x');
export const env = process.env;
export function load(require) {
  return require('x');
}
