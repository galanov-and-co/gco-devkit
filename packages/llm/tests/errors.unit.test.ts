import { describe, expect, it } from 'vitest';

import { classifyError } from '../src/errors.js';

describe('classifyError', () => {
  it('classifies an unrecognised object error as transient', () => {
    const err = new Error('boom');
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
  });

  it('is stateless: classifying the same error object twice returns the same kind', () => {
    const err = new Error('still broken');
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
  });

  it('classifies distinct error objects independently, and consistently with each other', () => {
    const a = new Error('a');
    const b = new Error('b');
    expect(classifyError(a)).toMatchObject({ kind: 'transient', cause: a });
    expect(classifyError(b)).toMatchObject({ kind: 'transient', cause: b });
  });

  it('classifies a non-object thrown value as transient, consistently across calls', () => {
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
