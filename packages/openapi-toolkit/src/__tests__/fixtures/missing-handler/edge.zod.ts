import { z as zod } from "zod";

export const GetAlphaQueryParams = zod.object({
  verbose: zod.string().optional(),
});
export const GetAlphaResponse = zod.object({ ok: zod.boolean() });

export const GetBetaQueryParams = zod.object({
  verbose: zod.string().optional(),
});
export const GetBetaResponse = zod.object({ ok: zod.boolean() });
