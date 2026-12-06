/**
 * The stub for a Durable Object, placed by who owns the object (portfolio/rules/devops/regions.md).
 *
 * An object never moves: the call that first reaches it decides where it lives. An `owned` object, one person's or
 * one tenant's, takes no hint and lives near the call that creates it. A `shared` object, read by people anywhere,
 * is placed in `SHARED_LOCATION_HINT`.
 */

/** Who an object belongs to: one owner, placed near them, or everyone, placed in one region. */
export type Placement = 'owned' | 'shared';

/** Where a shared object is placed. */
export const SHARED_LOCATION_HINT: DurableObjectLocationHint = 'enam';

/** The stub for the object named `name` in `namespace`, placed by `placement`. */
export function objectStub<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  name: string,
  placement: Placement,
): DurableObjectStub<T> {
  const id = namespace.idFromName(name);
  return placement === 'shared'
    ? namespace.get(id, { locationHint: SHARED_LOCATION_HINT })
    : namespace.get(id);
}
