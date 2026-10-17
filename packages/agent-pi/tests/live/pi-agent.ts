// What Pi's live files share: the models, the adapter on the recording `fetch`, and an agent on Pi over fal with the
// owner's key passed in code.
import { Harness } from '@earendil-works/pi-durable';

import { createAgentFrom, type Agent, type AgentConfig } from '../../../agent/src/agent.js';
import type {
  HarnessDeclaration,
  HarnessFactory,
  HarnessInput,
  Registry,
  RoutingTable,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import type { LogEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { eventLogDir } from '../../../agent/src/log.server.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { filterTable } from '../../../agent/src/routing.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { piRecorder, type PiRecorder } from '../../../agent/tests/live/pi-fetch.js';
import { liveEventLogDir } from '../../../agent/tests/live/setup.js';
import { createPiHarness, type OpenHarness } from '../../src/adapter.server.js';

/** The cheapest OpenAI and Anthropic models fal's OpenRouter endpoint serves that take images, tools and reasoning. */
export const OPENAI_MODEL = 'openai/gpt-5-nano';
export const ANTHROPIC_MODEL = 'anthropic/claude-haiku-4.5';

export const PI_MODEL = { harness: 'pi', id: OPENAI_MODEL, effort: 'low' } as const;
export const PI_CATEGORY = 'pilive';
export const piCell = { harness: 'pi', model: OPENAI_MODEL, effort: 'low', priority: 0 } as const;

export const openPi: OpenHarness = (storage, options, context) =>
  Harness.open(storage, options, context);

export type PiCall =
  { call: 'start'; spec: SessionSpec; input: HarnessInput } | { call: 'turn'; input: HarnessInput };

/** Pi's adapter on `recorder`'s `fetch`, noting the core's `start` and `turn` calls in `calls`. */
export function piFactory(recorder: PiRecorder, calls: PiCall[] = []): HarnessFactory {
  const inner = createPiHarness({ open: openPi, fetch: recorder.fetch });
  return (context) => {
    const harness = inner(context);
    return {
      start(spec, input) {
        calls.push({ call: 'start', spec, input });
        const session = harness.start(spec, input);
        return {
          events: session.events,
          message: (next) => session.message(next),
          turn: (next) => {
            calls.push({ call: 'turn', input: next });
            session.turn(next);
          },
          interrupt: () => session.interrupt(),
          kill: () => session.kill(),
          close: () => session.close(),
        };
      },
      end: () => harness.end!(),
    };
  };
}

export interface PiLive {
  readonly agent: Agent;
  readonly recorder: PiRecorder;
  readonly logged: LogEvent[];
  readonly calls: PiCall[];
}

export interface PiLiveOptions {
  /** Other harnesses of the agent, each with its adapter and its `auth`. */
  readonly others?: readonly {
    readonly declaration: HarnessDeclaration;
    readonly factory: HarnessFactory;
  }[];
  readonly table?: RoutingTable;
  /** The key passed in code; the owner's fal key by default. */
  readonly apiKey?: string;
}

/** An agent on Pi over fal, built with `createAgentFrom` on a recording `fetch`, logging to the live run's dir. */
export function piAgent(config: Partial<AgentConfig> = {}, options: PiLiveOptions = {}): PiLive {
  const recorder = piRecorder();
  const logged: LogEvent[] = [];
  const calls: PiCall[] = [];
  const others = options.others ?? [];
  const harnesses = [pi, ...others.map((other) => other.declaration)];
  const table: RoutingTable = {
    [PI_CATEGORY]: { kind: 'text', cells: [piCell] },
    ...options.table,
  };
  const registry: Registry = {
    build: 'server',
    harnesses,
    providers: [fal],
    adapters: {
      pi: piFactory(recorder, calls),
      ...Object.fromEntries(others.map((other) => [other.declaration.id, other.factory])),
    },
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
      eventLog: [onEvent((event) => logged.push(event)), eventLogDir(liveEventLogDir)],
    },
    serverInternals(),
  );
  return { agent, recorder, logged, calls };
}
