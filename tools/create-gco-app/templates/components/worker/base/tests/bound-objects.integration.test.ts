/**
 * Each bound class's lifecycle, run on its real host: createObject and eraseObject run the class's `setup` and
 * `deleteExternal`. The host runs here with its vars and its own classes only (`helpers/host-workers.ts`), so a class
 * whose `setup` or `deleteExternal` reaches anything but its own storage fails here. Name such a class in
 * `OUT_OF_REACH`, and test its lifecycle in its host's own suite: `add durable-object --class` writes
 * `tests/<stem>.unit.test.ts`, which creates, reads and erases the class. The class a host is created with has no such
 * file (its `object-shell.unit.test.ts` creates one but never erases it), so write one for it.
 */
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

/** The env names of bound classes whose `setup` or `deleteExternal` reaches beyond their own storage. */
const OUT_OF_REACH: readonly string[] = [];

/** The bound classes this test runs. */
const REACHED = OBJECT_BINDING_NAMES.filter((name) => !OUT_OF_REACH.includes(name));

describe.skipIf(REACHED.length === 0)('bound Durable Object classes', () => {
  it.each(REACHED)('creates, reads and erases a %s object on its host', async (name) => {
    const object = freshObject(name);
    const notSetUp = { notSetUp: true, method: 'objectStatus' };

    expect(await object.objectStatus()).toStrictEqual(notSetUp);
    await object.createObject();
    expect(await object.objectStatus()).not.toStrictEqual(notSetUp);
    await object.eraseObject();
    // The second answer is a class's that sets `eraseForGood`.
    const erased = [notSetUp, { gone: true, method: 'objectStatus' }];
    expect(erased).toContainEqual(await object.objectStatus());
  });
});
