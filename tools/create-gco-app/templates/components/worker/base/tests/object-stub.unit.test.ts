import { describe, expect, it } from 'vitest';

import { objectStub, SHARED_LOCATION_HINT } from '../src/object-stub';
import { fakeObjectNamespace } from './helpers/fake-objects';

describe('objectStub', () => {
  it('places a shared object in the shared region', () => {
    const fake = fakeObjectNamespace({});
    objectStub(fake.namespace, 'directory', 'shared');
    expect(SHARED_LOCATION_HINT).toBe('enam');
    expect(fake.calls).toEqual([
      { method: 'get', name: 'directory', options: { locationHint: 'enam' } },
    ]);
  });

  it('gives an owned object no hint, so it lives near the call that creates it', () => {
    const fake = fakeObjectNamespace({});
    objectStub(fake.namespace, 'tenant-1', 'owned');
    expect(fake.calls).toEqual([{ method: 'get', name: 'tenant-1', options: undefined }]);
  });

  it('answers a method the test gave the fake, and rejects one it did not', async () => {
    const fake = fakeObjectNamespace<Rpc.DurableObjectBranded & { ping(): string }>({
      ping: () => 'pong',
    });
    const stub = objectStub(fake.namespace, 'tenant-1', 'owned') as unknown as {
      ping(): Promise<string>;
      other(): Promise<unknown>;
    };
    await expect(stub.ping()).resolves.toBe('pong');
    await expect(stub.other()).rejects.toThrow('the fake object was given no "other"');
  });
});
