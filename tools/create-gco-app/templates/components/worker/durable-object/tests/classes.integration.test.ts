import { runInDurableObject } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import * as hostClasses from '@/classes.generated';
import { classes } from '@/worker.generated';

/**
 * Each class's namespace, which the runtime builds from the `[exports.<Class>]` tables in `wrangler.toml`: no
 * binding names it. `Cloudflare.Exports` types an export as a namespace only once `GlobalProps` declares it.
 */
const namespaces = exports as unknown as Readonly<Record<string, DurableObjectNamespace>>;

/** The host's class names, widened so a host whose list is empty type-checks too. */
const names: readonly string[] = classes;

describe.skipIf(names.length === 0)('the host classes', () => {
  it.each(names)('runs %s from the host config exports', async (name) => {
    const namespace = namespaces[name];
    expect(namespace).toBeDefined();

    const stub = namespace!.get(namespace!.idFromName('classes-test'));
    await runInDurableObject(stub, (instance) => {
      expect(instance).toBeInstanceOf((hostClasses as Record<string, unknown>)[name]);
    });
  });
});
