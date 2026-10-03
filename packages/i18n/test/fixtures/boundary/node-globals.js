// Boundary self-check fixture: every free reference below to a Node global must be reported for an entry point
// declared for no runtime. Never imported by the package itself.
export const bytes = Buffer.from('x');
export const env = globalThis.process.env;
export const root = global;
export const load = (name) => require(name);
export const later = self.setImmediate(() => undefined);
export const cancel = () => clearImmediate(later);
