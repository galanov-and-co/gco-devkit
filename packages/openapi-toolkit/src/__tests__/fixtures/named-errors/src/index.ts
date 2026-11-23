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

// @ts-expect-error a named status takes its declared body, never the `default` body
const namedAsDefault: ConnectThingResult = { status: 403, body: { code: "NOT_IMPLEMENTED", error: "x" } };

const undeclared: ConnectThingResult = { status: 503, body: { code: "UNAVAILABLE", error: "x" } };

const handlers = {
  connectThing: async (_req: { body: { name: string } }) => refused,
} satisfies EdgeStrictHandlers;

export { conflict, handlers, namedAsDefault, undeclared, wrong };
