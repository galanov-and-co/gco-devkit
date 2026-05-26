import type { Hono } from "hono";
import {
  MANUAL_OPERATIONS,
  registerEdgeRoutes,
  type EdgeStrictHandlers,
} from "../edge.strict.gen.js";
import type { AppBindings } from "../env.js";

// EdgeStrictHandlers is empty in the manual-only case — `satisfies {}`
// exercises the public type so a future regression that re-introduces a
// member would fail compilation here.
const handlers = {} satisfies EdgeStrictHandlers;

export function configure(app: Hono<AppBindings>): void {
  registerEdgeRoutes(app, handlers);
}

// Consume MANUAL_OPERATIONS so the const is not flagged as unused — also
// proves the manual table is surfaced as a callable `as const` tuple.
export const manualSummary: ReadonlyArray<string> = MANUAL_OPERATIONS.map(
  (op) => op.operationId,
);
