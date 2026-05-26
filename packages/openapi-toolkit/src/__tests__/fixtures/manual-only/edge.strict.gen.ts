// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`
import type { Hono } from 'hono';
import type { AppBindings } from './env.js';

export type EdgeStrictHandlers = {
};

export function registerEdgeRoutes(_app: Hono<AppBindings>, _h: EdgeStrictHandlers): void {
}

export const MANUAL_OPERATIONS = [
  { operationId: 'streamAlpha', path: '/alpha/stream', method: 'get' },
] as const;
