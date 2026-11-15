// Agents on fake registries, for tests: one or more fakes, an `onEvent` record and a shared timeline. Test-only.
import {
  createAgentFrom,
  type Agent,
  type AgentConfig,
  type AgentInternals,
  type Run,
} from '../../src/agent.js';
import type {
  HarnessDeclaration,
  MediaAdapter,
  ProviderDeclaration,
  RoutingTable,
} from '../../src/contracts.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { serverInternals } from '../../src/host.server.js';
import { onEvent, type EventSink } from '../../src/log.js';
import { FakeHarness, fakeDeclaration, type FakeOptions } from '../../src/testing/harness.js';
import type { FakeAttempt } from '../../src/testing/script.js';
import { fakeRegistry } from './registry.js';

export interface FakeSetup {
  agent: Agent;
  fakes: FakeHarness[];
  fake: FakeHarness;
  /** Every event the `onEvent` sink received. */
  logged: LogEvent[];
  /** Fake calls (`fake-a:start#0`, …) and logged event types, in order. */
  timeline: string[];
}

/** What the server entry supplies, for tests that call `createAgentFrom` themselves. */
export const hostInternals: AgentInternals = serverInternals();

export interface FakeSetupOptions {
  /** Attempts for the default fake, `fake-a` on a subscription. */
  attempts?: FakeAttempt[];
  /** Several fakes: each declaration with its attempts. Overrides `attempts`. */
  harnesses?: {
    declaration: HarnessDeclaration;
    attempts: FakeAttempt[];
    auth?: unknown;
    end?: FakeOptions['end'];
  }[];
  /** The default fake's `Harness.end()` (see `FakeOptions.end`). */
  end?: FakeOptions['end'];
  config?: Partial<AgentConfig>;
  table?: RoutingTable;
  /** The registry's provider declarations; `fakeRegistry`'s by default. */
  providers?: readonly ProviderDeclaration[];
  /** The registry's media adapters, by provider id. */
  media?: Record<string, () => MediaAdapter>;
  internals?: Partial<AgentInternals>;
}

export function fakeSetup(options: FakeSetupOptions = {}): FakeSetup {
  const timeline: string[] = [];
  const logged: LogEvent[] = [];
  const specs = options.harnesses ?? [
    {
      declaration: fakeDeclaration({ id: 'fake-a' }),
      attempts: options.attempts ?? [],
      ...(options.end === undefined ? {} : { end: options.end }),
    },
  ];
  const fakes = specs.map(
    (spec) =>
      new FakeHarness({
        declaration: spec.declaration,
        attempts: spec.attempts,
        timeline,
        ...(spec.end === undefined ? {} : { end: spec.end }),
      }),
  );
  const registry = fakeRegistry({
    harnesses: specs.map((spec) => spec.declaration),
    adapters: Object.fromEntries(fakes.map((fake) => [fake.declaration.id, fake.factory])),
    ...(options.table ? { table: options.table } : {}),
    ...(options.providers ? { providers: options.providers } : {}),
    ...(options.media ? { media: options.media } : {}),
  });
  const harnesses = Object.fromEntries(
    specs.map((spec) => [spec.declaration.id, { auth: spec.auth ?? 'subscription' }]),
  );
  const config = {
    harnesses,
    ...options.config,
    eventLog: [
      onEvent((event) => {
        logged.push(event);
        timeline.push(event.type);
      }),
      ...(options.config?.eventLog ?? []),
    ],
  } as AgentConfig;
  const agent = createAgentFrom(registry, config, { ...hostInternals, ...options.internals });
  return { agent, fakes, fake: fakes[0]!, logged, timeline };
}

/** Reads a run's whole stream. */
export async function collect(run: Run): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  for await (const event of run) events.push(event);
  return events;
}

/** The stream's event types, in order. */
export const types = (events: readonly { type: string }[]): string[] =>
  events.map((event) => event.type);

/** The final event of a stream. */
export function final(events: readonly RunStreamEvent[]): RunStreamEvent {
  const last = events.at(-1);
  if (last === undefined) throw new Error('empty stream');
  return last;
}

export const exact = (harness = 'fake-a', id = 'fake-model'): { harness: string; id: string } => ({
  harness,
  id,
});

/** The events of one type, typed. */
export const ofType = <T extends RunStreamEvent['type']>(
  events: readonly RunStreamEvent[],
  type: T,
): Extract<RunStreamEvent, { type: T }>[] =>
  events.filter((event): event is Extract<RunStreamEvent, { type: T }> => event.type === type);

/** Reads a run's stream in the background: the events so far, and the end of the reading. */
export function reading(run: Run): { events: RunStreamEvent[]; done: Promise<void> } {
  const events: RunStreamEvent[] = [];
  const done = (async () => {
    for await (const event of run) events.push(event);
  })();
  return { events, done };
}

/** Resolves once `check` holds, one macrotask at a time on real timers; fails after `tries`. */
export async function waitFor(check: () => boolean, what: string, tries = 500): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * An event sink that blocks the thread for `ms` at each event `matches` picks: a GC pause or a starved CI runner at
 * that point. A test whose order rests on a timer racing the core fails under it; one that waits on a signal does not.
 */
export const stallAt = (matches: (event: LogEvent) => boolean, ms: number): EventSink =>
  onEvent((event) => {
    if (matches(event)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  });

/**
 * Releases the manual gate, or the first-turn `hold`, of fake session `held` once fake session `ended` was closed: the
 * core closes a session whose events ended while it was idle, so a message sent after the release must resume it
 * (D29 S2). The gate or hold must be reached before `ended` closes: a release with neither pending does nothing, and
 * the test then hangs to its timeout.
 */
export async function releaseAfterClose(
  fake: FakeHarness,
  sessions: { ended: number; held: number },
): Promise<void> {
  const { ended, held } = sessions;
  await waitFor(
    () =>
      fake.callsOf('close').some((call) => call.session === ended) &&
      fake.callsOf('start').some((call) => call.session === held),
    `fake session ${ended} closed`,
  );
  fake.release(held);
}

/** A tool result's text parsed as JSON. */
export const parsed = (text: string): Record<string, unknown> =>
  JSON.parse(text) as Record<string, unknown>;
