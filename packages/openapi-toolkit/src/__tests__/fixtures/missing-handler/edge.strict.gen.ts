// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`
import type { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";

import type { GetAlphaResponse, GetBetaResponse } from "./edge.zod.js";
import { GetAlphaQueryParams, GetBetaQueryParams } from "./edge.zod.js";
import type { AppBindings } from "./env.js";
import { zValidator } from "./openapi-validator.js";

import type { RequestValidationError } from "./edge.errors.js";

export type GetAlphaResult =
  | { status: 200; body: z.infer<typeof GetAlphaResponse> }
  | { status: 422; body: RequestValidationError };

export type GetBetaResult =
  | { status: 200; body: z.infer<typeof GetBetaResponse> }
  | { status: 422; body: RequestValidationError };

export type EdgeStrictHandlers = {
  getAlpha: (req: {
    query: z.infer<typeof GetAlphaQueryParams>;
  }) => Promise<GetAlphaResult>;
  getBeta: (req: {
    query: z.infer<typeof GetBetaQueryParams>;
  }) => Promise<GetBetaResult>;
};

export function registerEdgeRoutes(
  app: Hono<AppBindings>,
  h: EdgeStrictHandlers,
): void {
  app.get("/alpha", zValidator("query", GetAlphaQueryParams), async (c) => {
    const result = await h.getAlpha({ query: c.req.valid("query") });
    return c.json(result.body, result.status as ContentfulStatusCode);
  });
  app.get("/beta", zValidator("query", GetBetaQueryParams), async (c) => {
    const result = await h.getBeta({ query: c.req.valid("query") });
    return c.json(result.body, result.status as ContentfulStatusCode);
  });
}
