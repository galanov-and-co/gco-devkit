import { z } from "zod";

export const GetAlphaQueryParams = z.object({ verbose: z.string().optional() });
export const GetAlphaResponse = z.object({ ok: z.boolean() });
