import type { ConnectThingResult, EdgeStrictHandlers } from "./generated/orval/edge.strict.gen.js";

const refused: ConnectThingResult = {
  status: 403,
  body: { code: "OWNERSHIP_NOT_CONFIRMED" },
};

const conflict: ConnectThingResult = {
  status: 409,
  body: { conflict: "already connected" },
};

// @ts-expect-error a 403 carries its declared error body, never the success body
const wrong: ConnectThingResult = { status: 403, body: { connected: true } };

const handlers = {
  connectThing: async (_req: { body: { name: string } }) => refused,
} satisfies EdgeStrictHandlers;

export { conflict, handlers, wrong };
