import { z } from "zod";

export const ConnectThingBody = z.object({ name: z.string() });
export const ConnectThingResponse = z.object({ connected: z.boolean() });
