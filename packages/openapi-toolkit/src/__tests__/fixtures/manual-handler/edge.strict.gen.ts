// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`
import type { z } from "zod";
import type { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppBindings } from "./env.js";
import { zValidator } from "./openapi-validator.js";
import type { RequestValidationError } from "./edge.errors.js";
import { GetAlphaQueryParams, GetAlphaResponse } from "./edge.zod.js";

export type GetAlphaResult =
  | { status: 200; body: z.infer<typeof GetAlphaResponse> }
  | { status: 422; body: RequestValidationError };

export type EdgeStrictHandlers = {
  getAlpha: (req: {
    query: z.infer<typeof GetAlphaQueryParams>;
  }) => Promise<GetAlphaResult>;
};

export function registerEdgeRoutes(
  app: Hono<AppBindings>,
  h: EdgeStrictHandlers,
): void {
  app.get("/alpha", zValidator("query", GetAlphaQueryParams), async (c) => {
    const result = await h.getAlpha({
      query: c.req.valid("query"),
    });
    return c.json(result.body, result.status as ContentfulStatusCode);
  });
}

export const MANUAL_OPERATIONS = [
  { operationId: "streamAlpha", path: "/alpha/stream", method: "get" },
] as const;
