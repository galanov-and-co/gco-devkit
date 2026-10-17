// What fal's media live files share: an agent on Pi over fal whose media provider sends through the logging `fetch`
// (setup.ts), the owner's key passed in code, and what a case reads from that log. The fal adapter is the package's
// own `fetch` calls, so the log holds every request a media job makes.
import { piFactory } from './pi-agent.js';
import { createAgentFrom, type Agent, type AgentConfig } from '../../../agent/src/agent.js';
import type {
  HarnessDeclaration,
  HarnessFactory,
  Registry,
  RoutingTable,
} from '../../../agent/src/contracts.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { routingTable } from '../../../agent/src/declarations/routing.js';
import type { LogEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { eventLogDir } from '../../../agent/src/log.server.js';
import { createFalMedia } from '../../../agent/src/providers/fal/media.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { filterTable } from '../../../agent/src/routing.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { piRecorder } from '../../../agent/tests/live/pi-fetch.js';
import {
  fetched,
  liveEventLogDir,
  liveFetch,
  type Fetched,
} from '../../../agent/tests/live/setup.js';

/** The `image-high` row's endpoint (src/declarations/routing.ts). */
export const IMAGE_ENDPOINT = routingTable['image-high'].cells[0].model;
/** The cheapest call the endpoint takes: its lowest quality at its smallest named size. */
export const CHEAP = { harness: 'pi', id: IMAGE_ENDPOINT, effort: 'low' } as const;
export const SMALL = 'square';

export const QUEUE_HOST = 'queue.fal.run';
export const PRICING_HOST = 'api.fal.ai';

/** A pricing reply the logging `fetch` passed on, with its body. */
export interface Priced {
  readonly url: string;
  readonly status: number;
  readonly body: unknown;
}

export interface FalLive {
  readonly agent: Agent;
  readonly logged: LogEvent[];
  /** For each logged event, how many requests the logging `fetch` had seen when it was logged. */
  readonly sentAt: number[];
  readonly priced: Priced[];
}

export interface FalLiveOptions {
  /** The key passed in code; the owner's fal key by default. */
  readonly apiKey?: string;
  readonly others?: readonly {
    readonly declaration: HarnessDeclaration;
    readonly factory: HarnessFactory;
  }[];
  readonly table?: RoutingTable;
}

/** An agent on Pi over fal with fal's media provider on the logging `fetch`, logging to the live run's directory. */
export function falAgent(config: Partial<AgentConfig> = {}, options: FalLiveOptions = {}): FalLive {
  const logged: LogEvent[] = [];
  const sentAt: number[] = [];
  const priced: Priced[] = [];
  const logging: typeof fetch = async (input, init) => {
    const response = await liveFetch(input, init);
    const url = new Request(input, init).url;
    // The pricing reads only: the sign request goes to the same host.
    if (new URL(url).hostname === PRICING_HOST && new URL(url).pathname.endsWith('/pricing')) {
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      priced.push({ url, status: response.status, body });
    }
    return response;
  };
  const others = options.others ?? [];
  const harnesses = [pi, ...others.map((other) => other.declaration)];
  const table: RoutingTable = { 'image-high': routingTable['image-high'], ...options.table };
  const registry: Registry = {
    build: 'server',
    harnesses,
    providers: [fal],
    adapters: {
      pi: piFactory(piRecorder()),
      ...Object.fromEntries(others.map((other) => [other.declaration.id, other.factory])),
    },
    media: { fal: () => createFalMedia({ fetch: logging }) },
    table,
    routes: filterTable(table, harnesses, 'server'),
  };
  const agent = createAgentFrom(
    registry,
    {
      harnesses: {
        pi: { auth: { provider: 'fal', apiKey: options.apiKey ?? falKey() } },
        ...Object.fromEntries(
          others.map((other) => [other.declaration.id, { auth: 'subscription' as const }]),
        ),
      },
      ...config,
      eventLog: [
        onEvent((event) => {
          logged.push(event);
          sentAt.push(fetched.length);
        }),
        eventLogDir(liveEventLogDir),
      ],
    },
    serverInternals(),
  );
  return { agent, logged, sentAt, priced };
}

export const hostOf = (entry: Pick<Fetched, 'url'>): string => new URL(entry.url).hostname;
/** The requests since `from` (an index into `fetched`) to fal's queue. */
export const queueSince = (from: number): Fetched[] =>
  fetched.slice(from).filter((entry) => hostOf(entry) === QUEUE_HOST);
/** The submits among them: a `POST` to the endpoint itself. */
export const submitsOf = (entries: readonly Fetched[]): Fetched[] =>
  entries.filter(
    (entry) => entry.method === 'POST' && entry.url === `https://${QUEUE_HOST}/${IMAGE_ENDPOINT}`,
  );
