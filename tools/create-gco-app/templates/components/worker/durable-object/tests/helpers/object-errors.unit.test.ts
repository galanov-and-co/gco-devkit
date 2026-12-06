import { describe, expect, it } from 'vitest';

import { isRemoteError, objectErrorsPlugin } from './object-errors';

describe('isRemoteError', () => {
  it('drops an error a Durable Object threw to its caller, and keeps any other', () => {
    expect(isRemoteError(Object.assign(new Error('thrown'), { remote: true }))).toBe(false);
    expect(isRemoteError(Object.assign(new Error('reset'), { durableObjectReset: true }))).toBe(
      false,
    );
    expect(isRemoteError(new Error('local'))).toBeUndefined();
    expect(isRemoteError('thrown string')).toBeUndefined();
  });

  it("is what the plugin sets as the test config's unhandled-error filter", () => {
    expect(objectErrorsPlugin().config().test.onUnhandledError).toBe(isRemoteError);
  });
});
