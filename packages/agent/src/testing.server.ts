// `@galanov-and-co/agent/testing` (G2, decision 9): the fake harness and the fake media provider, and an agent built on
// them, so a host tests its own code against the real core (runs, routing, jobs, the run's job table) on scripted
// answers, with no vendor and no network. The agent routes every category of the package's table, under the same
// names, to the one fake harness, `fake`, on the fake provider `fake-media`. It is the server build's: the run folder
// is under `os.tmpdir()`, as `createAgent`'s on Node.
import { createAgentFrom, type Agent, type AgentConfig } from './agent.js';
import type { HarnessDeclaration, Registry, RoutingTable } from './contracts.js';
import { routingTable } from './declarations/routing.js';
import { serverInternals } from './host.server.js';
import { filterTable } from './routing.js';
import { FakeHarness } from './testing/harness.js';
import {
  createFakeMedia,
  fakeMediaProvider,
  type FakeMedia,
  type FakeMediaScript,
} from './testing/media.js';
import type { FakeAttempt } from './testing/script.js';

/** The key the fake harness is declared with: no request carries it anywhere. */
export const TEST_KEY = 'test-key';

/** The fake harness's declaration: a keyed harness on `fake-media`, in both builds. */
export const testHarness = {
  id: 'fake',
  builds: ['server', 'edge'],
  needs: 'nothing',
  auth: ['apiKey'],
  textProtocols: ['openai-chat'],
  toolLevels: ['read', 'all'],
  tools: { read: { server: ['look'], edge: ['look'] }, all: { server: ['look'], edge: ['look'] } },
  knownGaps: [],
  midTurnInput: true,
  steerRefusal: true,
  structuredOutput: true,
  workspace: true,
  mcp: true,
  env: [],
} as const satisfies HarnessDeclaration;

/** Every category of the package's table, with its kind and effort, on the one cell `fake` / `fake-<category>`. */
export const testTable: RoutingTable = Object.fromEntries(
  Object.entries(routingTable as RoutingTable).map(([category, row]) => [
    category,
    {
      kind: row.kind,
      cells: [
        {
          harness: testHarness.id,
          model: `fake-${category}`,
          effort: row.cells[0]?.effort ?? 'medium',
          priority: 0,
        },
      ],
    },
  ]),
);

export interface TestAgentOptions {
  /** What each session the fake harness starts plays, one attempt per session, in order. */
  readonly attempts?: readonly FakeAttempt[];
  /** What the fake media provider answers. Default: every submit accepted, every poll in progress. */
  readonly media?: FakeMediaScript;
  /** What `createAgent` takes besides `harnesses`: tools, the event log, `maxSteps`. */
  readonly config?: Omit<AgentConfig, 'harnesses'>;
}

export interface TestAgent {
  /** The agent: the package's own core over the two fakes. */
  readonly agent: Agent;
  /** The fake harness: every call it received and every session it started. */
  readonly harness: FakeHarness;
  /** The fake media provider: every call it received, and `hold()` to keep calls waiting. */
  readonly media: FakeMedia;
}

/**
 * An agent whose one harness is the fake and whose one media provider is the fake, both on scripted answers. A
 * category of the package's table names the same kind of row here, so a host's `run({ model: 'review' })` and
 * `image({ model: 'image-high' })` work as written; an exact model names the harness `fake`.
 */
export function createTestAgent(options: TestAgentOptions = {}): TestAgent {
  const harness = new FakeHarness({
    declaration: testHarness,
    attempts: [...(options.attempts ?? [])],
  });
  const media = createFakeMedia(options.media);
  const harnesses = [testHarness] as const;
  const registry = {
    build: 'server',
    harnesses,
    providers: [fakeMediaProvider],
    adapters: { [testHarness.id]: harness.factory },
    media: { [fakeMediaProvider.id]: () => media.adapter },
    table: testTable,
    routes: filterTable(testTable, harnesses, 'server'),
  } as const satisfies Registry;
  const agent = createAgentFrom(
    registry,
    {
      ...options.config,
      harnesses: { fake: { auth: { provider: fakeMediaProvider.id, apiKey: TEST_KEY } } },
    },
    serverInternals(),
  );
  return { agent, harness, media };
}

export { FakeHarness, fakeDeclaration } from './testing/harness.js';
export type { FakeCall, FakeOptions, FakeToolResult } from './testing/harness.js';
export { answer, failsBeforeAck, oneShot, usage } from './testing/script.js';
export type { FakeAttempt, FakeEnd, FakeInterrupt, FakeStep } from './testing/script.js';
export {
  FAKE_BYTES,
  createFakeMedia,
  fakeMediaProvider,
  finished,
  inProgress,
} from './testing/media.js';
export type {
  Answer,
  FakeMedia,
  FakeMediaCall,
  FakeMediaScript,
  FakeMethod,
} from './testing/media.js';
/** The package's error, to script a failure as an answer. */
export { AgentError } from './errors.js';
