// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`
import type { z } from 'zod';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppBindings } from '../../env.js';
import { zValidator } from '../../middleware/openapi-validator.js';
import type { ErrorResponse } from './edge.errors.js';
import type { operations } from './edge.types.js';
import {
  ConnectThingBody,
  ConnectThingResponse,
} from './edge.zod.js';

export type ConnectThingResult =
  | { status: 200; body: z.infer<typeof ConnectThingResponse> }
  | { status: 403; body: operations['connectThing']['responses'][403]['content']['application/json'] }
  | { status: 409; body: operations['connectThing']['responses'][409]['content']['application/json'] }
  | { status: Exclude<ContentfulStatusCode, 200 | 403 | 409>; body: ErrorResponse };

export type EdgeStrictHandlers = {
  connectThing: (req: {
    body: z.infer<typeof ConnectThingBody>;
  }) => Promise<ConnectThingResult>;
};

export function registerEdgeRoutes(app: Hono<AppBindings>, h: EdgeStrictHandlers): void {
  app.post('/connect', zValidator('json', ConnectThingBody), async (c) => {
    const result = await h.connectThing({
      body: c.req.valid('json'),
    });
    return c.json(result.body, result.status as ContentfulStatusCode);
  });
}
