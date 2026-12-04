import type { MiddlewareHandler } from 'hono';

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

/** The session middleware for every D1 database this worker binds; `create-gco-app add binding` reaches it through `src/worker.generated.ts`. */
export const d1Session = d1Sessions(D1_SESSION_TARGETS);
