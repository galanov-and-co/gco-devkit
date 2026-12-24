import type { Context, MiddlewareHandler } from 'hono';

import type { AppBindings } from '../env.js';
import { bindings } from '../worker.generated.js';

/** One bound D1 database: its binding's env name, and the context variable its session goes in. */
export interface D1SessionTarget {
  readonly name: string;
  readonly variable: string;
}

/** The generated list, read through its common shape: an empty list's element type is `never`. */
const listed: readonly { readonly name: string; readonly kind: string; readonly to: string }[] =
  bindings;

const targets: D1SessionTarget[] = [];
// A loop, not filter and map: a worker bound to no D1 never calls their callbacks, which would fail its function
// coverage.
for (const binding of listed) {
  if (binding.kind === 'd1') targets.push({ name: binding.name, variable: `d1_${binding.to}` });
}

/** Each D1 binding `worker.generated.ts` lists, with its session variable, `d1_<database>`. */
export const D1_SESSION_TARGETS: readonly D1SessionTarget[] = targets;

/**
 * A middleware that opens a read-replication session on each of `targets` per request, and sets it on the context
 * as its variable (`AppBindings['Variables']`). It is the one file that reads a raw D1 binding: the lint exempts it.
 *
 * A session is typed as the database, since Drizzle's D1 driver takes only that type; a session answers the
 * `prepare` and `batch` calls Drizzle makes.
 */
export function d1Sessions(targets: readonly D1SessionTarget[]): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const raw = c.env as unknown as Readonly<Record<string, D1Database>>;
    const set = c.set as (variable: string, session: D1Database) => void;
    for (const { name, variable } of targets) {
      set(variable, raw[name]!.withSession('first-unconstrained') as unknown as D1Database);
    }
    await next();
  };
}

/** The env name of a D1 database this worker binds. */
type D1BindingName = Extract<(typeof bindings)[number], { kind: 'd1' }>['name'];

/**
 * A session on the D1 database bound as `name` whose first query reads the primary, for a read that must see the
 * latest write: an authorization check, above all. The request's own `d1_<database>` session may answer from a
 * replica that is behind.
 */
export function primarySession(
  c: Pick<Context<AppBindings>, 'env'>,
  name: D1BindingName,
): D1Database {
  const raw = c.env as unknown as Readonly<Record<string, D1Database>>;
  return raw[name]!.withSession('first-primary') as unknown as D1Database;
}

/** The session middleware for every D1 database this worker binds; `create-gco-app add binding` reaches it through `src/worker.generated.ts`. */
export const d1Session = d1Sessions(D1_SESSION_TARGETS);
