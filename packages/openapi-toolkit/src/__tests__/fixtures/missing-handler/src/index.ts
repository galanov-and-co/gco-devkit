import type { EdgeStrictHandlers } from "../edge.strict.gen.js";

const handlers = {
  getAlpha: async (_req: { query?: { verbose?: string } }) => ({
    status: 200 as const,
    body: { ok: true as const },
  }),
  // getBeta intentionally omitted
} satisfies EdgeStrictHandlers;

export { handlers };
