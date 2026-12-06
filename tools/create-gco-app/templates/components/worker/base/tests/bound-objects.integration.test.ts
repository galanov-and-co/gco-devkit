import { OBJECT_BINDING_NAMES } from '@tests/helpers/test-env';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { objectStub } from '@/object-stub';

/** The lifecycle every bound class has from its host's shell, called over RPC. */
interface ShellMethods {
  createObject(): Promise<void>;
  objectStatus(): Promise<unknown>;
  eraseObject(): Promise<void>;
}

/** Each bound namespace by its env name: the host's own script, which the pool runs as an auxiliary worker. */
const namespaces = env as unknown as Readonly<Record<string, DurableObjectNamespace>>;

/** A fresh object of the class `name` binds, reached through the stub helper. */
function freshObject(name: string): ShellMethods {
  const stub = objectStub(namespaces[name]!, `bound-objects-${crypto.randomUUID()}`, 'owned');
  return stub as unknown as ShellMethods;
}

describe.skipIf(OBJECT_BINDING_NAMES.length === 0)('bound Durable Object classes', () => {
  it.each(OBJECT_BINDING_NAMES)(
    'creates, reads and erases a %s object on its host',
    async (name) => {
      const object = freshObject(name);
      const notSetUp = { notSetUp: true, method: 'objectStatus' };

      expect(await object.objectStatus()).toStrictEqual(notSetUp);
      await object.createObject();
      expect(await object.objectStatus()).not.toStrictEqual(notSetUp);
      await object.eraseObject();
      expect(await object.objectStatus()).toStrictEqual(notSetUp);
    },
  );
});
