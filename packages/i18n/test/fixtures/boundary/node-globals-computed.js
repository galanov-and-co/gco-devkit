// Boundary self-check fixture: a computed read with a string-literal key is a free reference like the dotted form,
// and must be reported. Each name appears on this one line only.
export const later = globalThis['setImmediate'];
export const bytes = self['Buffer'];
