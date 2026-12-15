import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { D1_SESSION_TARGETS, d1Sessions, primarySession } from '@/middleware/d1-session';
import { bindings } from '@/worker.generated.js';

/** A stand-in D1 binding whose session names the binding and the constraint it was opened with. */
function stubDatabase(name: string): D1Database {
  return {
    withSession: (constraint: string) => ({ session: name, constraint }),
  } as unknown as D1Database;
}

/** What a route behind `d1Sessions(targets)` reads from each target's variable, over stand-in bindings. */
async function sessionsSeen(targets: Parameters<typeof d1Sessions>[0]): Promise<unknown> {
  const app = new Hono<AppBindings>();
  app.use('*', d1Sessions(targets));
  app.get('/', (c) => {
    const get = c.get as (variable: string) => unknown;
    return c.json(Object.fromEntries(targets.map(({ variable }) => [variable, get(variable)])));
  });
  const env = Object.fromEntries(targets.map(({ name }) => [name, stubDatabase(name)]));
  const res = await app.request('/', undefined, env);
  return res.json();
}

describe('d1Sessions', () => {
  it('sets each database’s session as its variable, opened first-unconstrained', async () => {
    await expect(
      sessionsSeen([
        { name: 'DB_MAIN', variable: 'd1_main' },
        { name: 'DB_AUDIT', variable: 'd1_audit' },
      ]),
    ).resolves.toStrictEqual({
      d1_main: { session: 'DB_MAIN', constraint: 'first-unconstrained' },
      d1_audit: { session: 'DB_AUDIT', constraint: 'first-unconstrained' },
    });
  });

  it('targets every D1 binding the generated file lists, as d1_<database>', () => {
    const listed: readonly { readonly name: string; readonly kind: string; readonly to: string }[] =
      bindings;

    expect(D1_SESSION_TARGETS).toStrictEqual(
      listed
        .filter((binding) => binding.kind === 'd1')
        .map((binding) => ({ name: binding.name, variable: `d1_${binding.to}` })),
    );
  });
});

describe('primarySession', () => {
  it('opens a first-primary session on the named binding', () => {
    const env = { DB_MAIN: stubDatabase('DB_MAIN'), DB_AUDIT: stubDatabase('DB_AUDIT') };
    const c = { env } as unknown as Parameters<typeof primarySession>[0];

    // `never`: the names the type admits are this worker's own, and it may bind no D1.
    expect(primarySession(c, 'DB_AUDIT' as never)).toStrictEqual({
      session: 'DB_AUDIT',
      constraint: 'first-primary',
    });
  });
});
