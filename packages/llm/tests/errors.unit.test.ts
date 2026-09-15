import { describe, expect, it } from 'vitest';

import { classifyError } from '../src/errors.js';

describe('classifyError', () => {
  it('classifies an unrecognised object error as transient the first time', () => {
    const err = new Error('boom');
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
  });

  it('escalates the same unrecognised error object to fatal on a second classification', () => {
    const err = new Error('still broken');
    classifyError(err); // first: transient, and remembered
    expect(classifyError(err)).toMatchObject({ kind: 'fatal', cause: err });
  });

  it('tracks distinct error objects independently', () => {
    const a = new Error('a');
    const b = new Error('b');
    classifyError(a);
    // b has never been seen, so it is still transient even though a just escalated
    expect(classifyError(b)).toMatchObject({ kind: 'transient', cause: b });
  });

  it('classifies a non-object thrown value as transient (no identity to track)', () => {
    expect(classifyError('a string error')).toMatchObject({
      kind: 'transient',
      cause: 'a string error',
    });
    expect(classifyError('a string error')).toMatchObject({
      kind: 'transient',
      cause: 'a string error',
    });
  });

  it('classifies null as transient', () => {
    expect(classifyError(null)).toMatchObject({ kind: 'transient', cause: null });
  });
});
